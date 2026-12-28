import type { StreamedBytes } from './content-stream.ts';
import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { Page } from '../cos/page-tree.ts';
import type { Color } from './draw-target.ts';
import type { FontCache } from './font-cache.ts';
import type { FormBBox } from './form-geometry.ts';
import type { FormState } from './interpreter-context.ts';
import type { PageImageState } from './image-cache.ts';
import { IDENTITY, type Matrix } from './matrix.ts';
import type { OptionalContent } from './optional-content.ts';
import type { OperatorBudget } from './operator-reader.ts';
import { usesDirectCmyk } from './page-scope.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { type Shading, resolveShading } from './shading.ts';
import type { GlyphState } from './type3-glyphs.ts';

export const MAX_PATTERN_DEPTH = 16;
export const MAX_PATTERN_STREAM_BYTES = 16 * 1024 * 1024;
export const MAX_PATTERN_TOTAL_BYTES = 64 * 1024 * 1024;

export type PatternState = {
  readonly active: Set<object>;
  bytes: number;
  readonly streamBytes: Map<PdfStream, Uint8Array>;
};

export function createPatternState(): PatternState {
  return { active: new Set(), bytes: 0, streamBytes: new Map() };
}

export type PatternRuntime = {
  readonly document: CosDocument;
  readonly page: Page;
  readonly recorder: ProblemRecorder;
  readonly fonts: FontCache;
  readonly operatorBudget: OperatorBudget;
  readonly formState: FormState;
  readonly patternState: PatternState;
  readonly imageState: PageImageState;
  readonly optionalContent: OptionalContent;
  readonly glyphs: GlyphState;
  readonly fallbackResources: PdfDictionary | undefined;
  readonly maxGlyphs: number;
  readonly streamed: StreamedBytes;
};

export type TilingPattern = {
  readonly kind: 'tiling';
  readonly object: object;
  readonly paintType: 1 | 2;
  readonly tilingType: 1 | 2 | 3;
  readonly bbox: FormBBox;
  readonly xStep: number;
  readonly yStep: number;
  readonly matrix: Matrix;
  readonly stream: PdfStream;
  readonly resources: PdfDictionary | undefined;
  readonly directCmyk: boolean;
  readonly runtime: PatternRuntime;
};

export type ShadingPattern = {
  readonly kind: 'shading-pattern';
  readonly object: object;
  readonly matrix: Matrix;
  readonly shading: Shading;
};

export type ResolvedPattern = TilingPattern | ShadingPattern;

export type SelectedPattern = {
  readonly pattern: ResolvedPattern;
  readonly baseColor: Color | undefined;
};

export type PatternResolutionContext = {
  readonly document: CosDocument;
  readonly page: Page;
  readonly resources: PdfDictionary | undefined;
  readonly recorder: ProblemRecorder;
  readonly fonts: FontCache;
  readonly operatorBudget: OperatorBudget;
  readonly formState: FormState;
  readonly patternState: PatternState;
  readonly imageState: PageImageState;
  readonly optionalContent: OptionalContent;
  readonly glyphs: GlyphState;
  readonly maxGlyphs: number;
  readonly streamed: StreamedBytes;
};

export function resolveNamedPattern(
  context: PatternResolutionContext,
  name: string,
): ResolvedPattern {
  const resources = context.resources;
  if (resources === undefined) {
    throw new PdfError(`La página no tiene recursos para el patrón /${name}`);
  }
  const patternsEntry = resources.entries.get('Pattern');
  if (patternsEntry === undefined) {
    throw new PdfError(`No hay /Pattern en los recursos para /${name}`);
  }
  const patterns = asDictionary(context.document.resolve(patternsEntry));
  if (patterns === undefined) {
    throw new PdfError('Se esperaba un diccionario en /Pattern de los recursos');
  }
  const entry = patterns.entries.get(name);
  if (entry === undefined) {
    throw new PdfError(`No existe el patrón /${name} en los recursos`);
  }
  const value = context.document.resolve(entry);
  if (value === null || typeof value !== 'object') {
    throw new PdfError(`El patrón /${name} no es válido`);
  }
  let dictionary: PdfDictionary;
  if (value.kind === 'stream') dictionary = value.dictionary;
  else if (value.kind === 'dictionary') dictionary = value;
  else throw new PdfError(`El patrón /${name} no es un diccionario`);

  const patternType = requireNumber(context.document, dictionary, 'PatternType', `patrón /${name}`);
  if (!Number.isInteger(patternType)) {
    throw new PdfError(`El /PatternType del patrón /${name} no es entero`);
  }
  if (patternType === 1) {
    if (value.kind !== 'stream') {
      throw new PdfError(`El patrón de mosaico /${name} no es un stream`);
    }
    return resolveTilingPattern(context, value, dictionary, name);
  }
  if (patternType === 2) {
    const shadingEntry = dictionary.entries.get('Shading');
    if (shadingEntry === undefined) {
      throw new PdfError(`El patrón de sombreado /${name} no tiene /Shading`);
    }
    const shading = resolveShading(context.document, context.resources, shadingEntry);
    const matrix = readMatrix(context.document, dictionary, `patrón /${name}`);
    if (shading.kind === 'mesh' && shading.problem !== undefined) {
      addProblem(context.recorder, shading.problem);
    }
    return { kind: 'shading-pattern', object: value, matrix, shading };
  }
  throw new PdfError(`Tipo de patrón no admitido en /${name}: ${patternType}`);
}

function resolveTilingPattern(
  context: PatternResolutionContext,
  stream: PdfStream,
  dictionary: PdfDictionary,
  name: string,
): TilingPattern {
  const document = context.document;
  const paintType = requireNumber(document, dictionary, 'PaintType', `patrón /${name}`);
  if (paintType !== 1 && paintType !== 2) {
    throw new PdfError(`/PaintType del patrón /${name} no es válido: ${paintType}`);
  }
  const tilingType = requireNumber(document, dictionary, 'TilingType', `patrón /${name}`);
  if (tilingType !== 1 && tilingType !== 2 && tilingType !== 3) {
    throw new PdfError(`/TilingType del patrón /${name} no es válido: ${tilingType}`);
  }
  const paintKind: 1 | 2 = paintType === 1 ? 1 : 2;
  const tilingKind: 1 | 2 | 3 = tilingType === 1 ? 1 : tilingType === 2 ? 2 : 3;
  const bbox = readBBox(document, dictionary, `patrón /${name}`);
  const xStep = requireStep(document, dictionary, 'XStep', `patrón /${name}`);
  const yStep = requireStep(document, dictionary, 'YStep', `patrón /${name}`);
  const matrix = readMatrix(document, dictionary, `patrón /${name}`);
  const resourcesEntry = dictionary.entries.get('Resources');
  let resources: PdfDictionary | undefined;
  if (resourcesEntry !== undefined) {
    resources = asDictionary(document.resolve(resourcesEntry));
    if (resources === undefined) {
      throw new PdfError(`/Resources del patrón /${name} no es un diccionario`);
    }
  }
  const runtime: PatternRuntime = {
    document,
    page: context.page,
    recorder: context.recorder,
    fonts: context.fonts,
    operatorBudget: context.operatorBudget,
    formState: context.formState,
    patternState: context.patternState,
    imageState: context.imageState,
    optionalContent: context.optionalContent,
    glyphs: context.glyphs,
    fallbackResources: context.resources,
    maxGlyphs: context.maxGlyphs,
    streamed: context.streamed,
  };
  return {
    kind: 'tiling',
    object: stream,
    paintType: paintKind,
    tilingType: tilingKind,
    bbox,
    xStep,
    yStep,
    matrix,
    stream,
    resources,
    directCmyk: usesDirectCmyk(document),
    runtime,
  };
}

function readBBox(document: CosDocument, dictionary: PdfDictionary, what: string): FormBBox {
  const numbers = readFixedNumbers(
    document,
    dictionary.entries.get('BBox'),
    4,
    `/BBox del ${what}`,
  );
  const left = numbers[0] ?? 0;
  const bottom = numbers[1] ?? 0;
  const right = numbers[2] ?? 0;
  const top = numbers[3] ?? 0;
  if (!(right > left) || !(top > bottom)) {
    throw new PdfError(`/BBox del ${what} no tiene área`);
  }
  return { left, bottom, right, top };
}

function readMatrix(document: CosDocument, dictionary: PdfDictionary, what: string): Matrix {
  const entry = dictionary.entries.get('Matrix');
  if (entry === undefined) return IDENTITY;
  const numbers = readFixedNumbers(document, entry, 6, `/Matrix del ${what}`);
  return {
    a: numbers[0] ?? 0,
    b: numbers[1] ?? 0,
    c: numbers[2] ?? 0,
    d: numbers[3] ?? 0,
    e: numbers[4] ?? 0,
    f: numbers[5] ?? 0,
  };
}

function readFixedNumbers(
  document: CosDocument,
  entry: PdfObject | undefined,
  expected: number,
  what: string,
): number[] {
  if (entry === undefined) throw new PdfError(`Falta ${what}`);
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError(`${what} no es un array`);
  }
  if (value.items.length !== expected) {
    throw new PdfError(`${what} debe tener ${expected} números`);
  }
  const numbers: number[] = [];
  for (const item of value.items) {
    const number = document.resolve(item);
    if (typeof number !== 'number' || !Number.isFinite(number)) {
      throw new PdfError(`${what} contiene un valor no finito`);
    }
    numbers.push(number);
  }
  return numbers;
}

function requireStep(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  what: string,
): number {
  const value = requireNumber(document, dictionary, key, what);
  if (value === 0) throw new PdfError(`/${key} del ${what} no puede ser cero`);
  return Math.abs(value);
}

function requireNumber(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  what: string,
): number {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) throw new PdfError(`Falta /${key} en el ${what}`);
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new PdfError(`/${key} del ${what} no es un número finito`);
  }
  return value;
}
