import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError, PdfStreamLimitError } from '../cos/pdf-error.ts';
import { findStreamBytes } from '../cos/stream-bytes.ts';
import { CHANNEL_MAX, toChannel, writeRgb } from './color-space.ts';
import { MeshCache } from './mesh-cache.ts';
import type { MeshFormat, ParsedMesh, StoredMesh } from './mesh-data.ts';
import { parsePatchMesh } from './mesh-patch-data.ts';
import { parseFreeFormMesh, parseLatticeMesh } from './mesh-triangle-data.ts';
import { compileFunction } from './pdf-function.ts';
import { clearSample } from './shading-sample.ts';
import type { MeshShading, ShadingHeader, TintFunction } from './shading.ts';
import { readFixedNumbers, requireShadingNumber } from './shading-entries.ts';

type MeshType = 4 | 5 | 6 | 7;

const MAX_MESH_STREAM_BYTES = 16 * 1024 * 1024;
const TINT_TABLE_SIZE = 4096;
const COORDINATE_BITS: ReadonlySet<number> = new Set([1, 2, 4, 8, 12, 16, 24, 32]);
const COMPONENT_BITS: ReadonlySet<number> = new Set([1, 2, 4, 8, 12, 16]);
const FLAG_BITS: ReadonlySet<number> = new Set([2, 4, 8]);

const meshCaches = new WeakMap<CosDocument, MeshCache>();

export function resolveMeshShading(
  document: CosDocument,
  stream: PdfStream,
  type: MeshType,
  header: ShadingHeader,
): MeshShading {
  const dictionary = stream.dictionary;
  const functionEntry = dictionary.entries.get('Function');
  const fn = functionEntry === undefined ? undefined : compileFunction(document, functionEntry);
  if (fn !== undefined) {
    if (header.colorSpace.kind === 'indexed') {
      throw new PdfError('Espacio de color del sombreado no admitido: /Indexed con /Function');
    }
    if (fn.inputCount !== 1 || fn.outputCount !== header.colorSpace.components) {
      throw new PdfError('La función del sombreado de malla no tiene la aridad esperada');
    }
  }
  const indexed = header.colorSpace.kind === 'indexed' ? header.colorSpace : undefined;
  const colorSpace = indexed?.base ?? header.colorSpace;
  const components = fn === undefined ? colorSpace.components : 1;
  const { geometry, problem } = parseMesh(document, stream, type, components, indexed?.table);
  let tint: TintFunction | undefined;
  if (fn !== undefined) {
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    for (const value of geometry.kind === 'streamed' ? [] : geometry.values) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    tint = { function: fn, low, high, table: undefined };
  }
  return { ...header, colorSpace, kind: 'mesh', geometry, problem, tint };
}

export function writeMeshColor(
  shading: MeshShading,
  values: Float64Array,
  out: Float64Array,
): void {
  if (shading.colorSpace.kind === 'none') {
    clearSample(out);
    return;
  }
  const { tint, rgb } = shading;
  if (tint === undefined) {
    writeRgb(shading.colorSpace, values, rgb);
    for (let channel = 0; channel < 3; channel++) {
      out[channel] = toChannel(rgb[channel] ?? 0) / CHANNEL_MAX;
    }
  } else {
    tint.table ??= buildTintTable(shading, tint);
    const span = tint.high - tint.low;
    const ratio = span > 0 ? ((values[0] ?? 0) - tint.low) / span : 0;
    const entry = Math.round(Math.min(1, Math.max(0, ratio)) * (TINT_TABLE_SIZE - 1));
    for (let channel = 0; channel < 3; channel++) {
      out[channel] = tint.table[3 * entry + channel] ?? 0;
    }
  }
  out[3] = 1;
}

function buildTintTable(shading: MeshShading, tint: TintFunction): Float32Array {
  const table = new Float32Array(3 * TINT_TABLE_SIZE);
  const input = new Float64Array(1);
  const outputs = new Float64Array(shading.colorSpace.components);
  const rgb = new Float64Array(3);
  for (let entry = 0; entry < TINT_TABLE_SIZE; entry++) {
    input[0] = tint.low + ((tint.high - tint.low) * entry) / (TINT_TABLE_SIZE - 1);
    tint.function.evaluate(input, outputs, 0);
    writeRgb(shading.colorSpace, outputs, rgb);
    for (let channel = 0; channel < 3; channel++) {
      table[3 * entry + channel] = toChannel(rgb[channel] ?? 0) / CHANNEL_MAX;
    }
  }
  return table;
}

function parseMesh(
  document: CosDocument,
  stream: PdfStream,
  type: MeshType,
  components: number,
  palette: Float64Array | undefined,
): ParsedMesh {
  const cache = meshCaches.get(document) ?? new MeshCache();
  meshCaches.set(document, cache);
  const cached = cache.find(stream, components, palette);
  if (cached !== undefined) return cached;
  const dictionary = stream.dictionary;
  const decoded = palette === undefined ? components : 1;
  const format = readFormat(document, dictionary, type, decoded);
  const perRow = type === 5 ? readVerticesPerRow(document, dictionary) : 0;
  const open = findStreamBytes(document, stream);
  const streamed: ParsedMesh | undefined =
    open === undefined
      ? undefined
      : {
          geometry: {
            kind: 'streamed',
            type,
            components,
            format,
            verticesPerRow: perRow,
            palette,
            open,
          },
          problem: undefined,
        };
  let parsed: ParsedMesh | undefined = parseStored(
    document,
    stream,
    type,
    format,
    perRow,
    streamed !== undefined,
  );
  if (parsed === undefined || (parsed.limited === true && streamed !== undefined)) {
    if (streamed === undefined) throw new PdfError('La malla no se puede leer a trozos');
    parsed = streamed;
  } else if (palette !== undefined) {
    parsed = expandIndices(parsed, palette, components);
  }
  cache.remember(stream, palette, parsed);
  return parsed;
}

function parseStored(
  document: CosDocument,
  stream: PdfStream,
  type: MeshType,
  format: MeshFormat,
  verticesPerRow: number,
  streamable: boolean,
): StoredMesh | undefined {
  let data: Uint8Array;
  try {
    data = document.readStream(stream, MAX_MESH_STREAM_BYTES);
  } catch (error) {
    if (streamable && error instanceof PdfStreamLimitError) return undefined;
    throw error;
  }
  if (type === 4) return parseFreeFormMesh(data, format);
  if (type === 5) return parseLatticeMesh(data, format, verticesPerRow);
  return parsePatchMesh(data, format, type === 7);
}

function expandIndices(parsed: ParsedMesh, table: Float64Array, components: number): ParsedMesh {
  if (parsed.geometry.kind === 'streamed') return parsed;
  const indices = parsed.geometry.values;
  const highest = table.length / components - 1;
  const values = new Float32Array(indices.length * components);
  for (let vertex = 0; vertex < indices.length; vertex++) {
    const entry = Math.min(highest, Math.max(0, Math.round(indices[vertex] ?? 0)));
    for (let index = 0; index < components; index++) {
      values[vertex * components + index] = table[entry * components + index] ?? 0;
    }
  }
  return { ...parsed, geometry: { ...parsed.geometry, components, values } };
}

function readFormat(
  document: CosDocument,
  dictionary: PdfDictionary,
  type: MeshType,
  components: number,
): MeshFormat {
  const decodeEntry = dictionary.entries.get('Decode');
  if (decodeEntry === undefined) throw new PdfError('El sombreado no tiene /Decode');
  const decode = readFixedNumbers(
    document,
    decodeEntry,
    4 + 2 * components,
    '/Decode del sombreado',
  );
  return {
    bitsPerCoordinate: readBitWidth(document, dictionary, 'BitsPerCoordinate', COORDINATE_BITS),
    bitsPerComponent: readBitWidth(document, dictionary, 'BitsPerComponent', COMPONENT_BITS),
    bitsPerFlag: type === 5 ? 0 : readBitWidth(document, dictionary, 'BitsPerFlag', FLAG_BITS),
    components,
    decode: Float64Array.from(decode),
  };
}

function readBitWidth(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  allowed: ReadonlySet<number>,
): number {
  const width = requireShadingNumber(document, dictionary, key);
  if (!allowed.has(width)) throw new PdfError(`/${key} del sombreado no es válido: ${width}`);
  return width;
}

function readVerticesPerRow(document: CosDocument, dictionary: PdfDictionary): number {
  const count = requireShadingNumber(document, dictionary, 'VerticesPerRow');
  if (!Number.isInteger(count) || count < 2) {
    throw new PdfError(`/VerticesPerRow del sombreado no es válido: ${count}`);
  }
  return count;
}
