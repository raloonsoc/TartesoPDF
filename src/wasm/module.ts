import { ByteWriter } from './byte-writer.ts';
import type { FunctionDefinition, FunctionImport, ValueType } from './function.ts';
import { type Emission, type Global, globalAt } from './instructions.ts';
import { WasmError } from './wasm-error.ts';

export type ModuleDefinition = {
  readonly imports?: readonly FunctionImport[];
  readonly memory?: { readonly minimumPages: number; readonly maximumPages: number };
  readonly globals?: number;
  readonly functions: readonly FunctionDefinition[];
};

const MAX_MODULE_BYTES = 16 * 1024 * 1024;
const MAX_MEMORY_PAGES = 65536;
const PREAMBLE = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const TYPE_CODES: Readonly<Record<ValueType, number>> = { i32: 0x7f, f64: 0x7c };
const SECTION = { type: 1, import: 2, function: 3, memory: 5, global: 6, export: 7, code: 10 };
const FUNCTION_TYPE = 0x60;
const FUNCTION_KIND = 0x00;
const MEMORY_KIND = 0x02;
const LIMITS_WITH_MAXIMUM = 0x01;
const MUTABLE = 0x01;
const I32_CONST = 0x41;
const END = 0x0b;
const IMPORT_MODULE = 'env';
const MEMORY_EXPORT = 'memory';

export function declareGlobals(count: number): Global[] {
  return Array.from({ length: count }, (_, index) => globalAt(index));
}

export function assembleModule(definition: ModuleDefinition): Uint8Array<ArrayBuffer> {
  const imports = definition.imports ?? [];
  const functions = definition.functions;
  const signatures = [...imports, ...functions];
  const indices = new Map(signatures.map((signature, index) => [signature.name, index]));
  if (indices.size !== signatures.length) throw new WasmError('Hay funciones con el mismo nombre');
  const out = new ByteWriter(MAX_MODULE_BYTES);
  for (const byte of PREAMBLE) out.byte(byte);
  section(out, SECTION.type, signatures.length, (content, index) => {
    const signature = signatures[index];
    content.byte(FUNCTION_TYPE);
    for (const types of [signature?.params ?? [], signature?.results ?? []]) {
      content.unsigned(types.length);
      for (const type of types) content.byte(TYPE_CODES[type]);
    }
  });
  if (imports.length > 0) {
    section(out, SECTION.import, imports.length, (content, index) => {
      text(content, IMPORT_MODULE);
      text(content, imports[index]?.name ?? '');
      content.byte(FUNCTION_KIND);
      content.unsigned(index);
    });
  }
  section(out, SECTION.function, functions.length, (content, index) => {
    content.unsigned(imports.length + index);
  });
  const limits = definition.memory;
  if (limits !== undefined) {
    requireLimits(limits.minimumPages, limits.maximumPages);
    section(out, SECTION.memory, 1, (content) => {
      content.byte(LIMITS_WITH_MAXIMUM);
      content.unsigned(limits.minimumPages);
      content.unsigned(limits.maximumPages);
    });
  }
  if (definition.globals !== undefined) {
    section(out, SECTION.global, definition.globals, (content) => {
      content.byte(TYPE_CODES.i32);
      content.byte(MUTABLE);
      content.byte(I32_CONST);
      content.signed(0);
      content.byte(END);
    });
  }
  const exportCount = functions.length + (limits === undefined ? 0 : 1);
  section(out, SECTION.export, exportCount, (content, index) => {
    const exported = functions[index];
    text(content, exported?.name ?? MEMORY_EXPORT);
    content.byte(exported === undefined ? MEMORY_KIND : FUNCTION_KIND);
    content.unsigned(exported === undefined ? 0 : imports.length + index);
  });
  section(out, SECTION.code, functions.length, (content, index) => {
    const body = functions[index];
    if (body !== undefined) encodeBody(content, body, indices, definition.globals ?? 0);
  });
  return out.finish();
}

function encodeBody(
  out: ByteWriter,
  definition: FunctionDefinition,
  functions: ReadonlyMap<string, number>,
  globals: number,
): void {
  const code = new ByteWriter(MAX_MODULE_BYTES);
  code.unsigned(definition.locals.length);
  for (const type of definition.locals) {
    code.unsigned(1);
    code.byte(TYPE_CODES[type]);
  }
  const locals = definition.params.length + definition.locals.length;
  const emission: Emission = { out: code, functions, locals, globals, depth: 0 };
  for (const node of definition.body()) node(emission);
  code.byte(END);
  const bytes = code.finish();
  out.unsigned(bytes.length);
  out.append(bytes);
}

function requireLimits(minimum: number, maximum: number): void {
  const valid =
    Number.isInteger(minimum) &&
    Number.isInteger(maximum) &&
    minimum >= 0 &&
    minimum <= maximum &&
    maximum <= MAX_MEMORY_PAGES;
  if (valid) return;
  throw new WasmError(`Límites de memoria no válidos: ${minimum} y ${maximum} páginas`);
}

function section(
  out: ByteWriter,
  id: number,
  count: number,
  entry: (content: ByteWriter, index: number) => void,
): void {
  const content = new ByteWriter(MAX_MODULE_BYTES);
  content.unsigned(count);
  for (let index = 0; index < count; index++) entry(content, index);
  const bytes = content.finish();
  out.byte(id);
  out.unsigned(bytes.length);
  out.append(bytes);
}

function text(out: ByteWriter, value: string): void {
  const bytes = new TextEncoder().encode(value);
  out.unsigned(bytes.length);
  out.append(bytes);
}
