import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { adaptationToSrgb, type WhitePoint } from './cie-color.ts';
import {
  type ColorSpace,
  DEVICE_CMYK,
  DEVICE_GRAY,
  DEVICE_RGB,
  MAX_COLOR_COMPONENTS,
  unitRanges,
  writeRgb,
} from './color-space.ts';
import { readNumbersArray } from './function-values.ts';
import { compileFunction } from './pdf-function.ts';

export type ColorSpaceResolution =
  | { readonly kind: 'supported'; readonly space: ColorSpace }
  | { readonly kind: 'pattern'; readonly base: ColorSpace | undefined }
  | { readonly kind: 'unsupported'; readonly problem: string };

type Parsed = Exclude<ColorSpaceResolution, { kind: 'unsupported' }>;

type ParseState = {
  readonly document: CosDocument;
  readonly resources: PdfDictionary | undefined;
  readonly active: Set<PdfArray>;
};

type CachedSpace = {
  readonly resources: PdfDictionary | undefined;
  readonly outcome: Parsed | PdfError;
};

const MAX_COLOR_SPACE_DEPTH = 8;
const NAMED_DEPTH = 1;
const MAX_HIVAL = 255;
const MAX_LOOKUP_BYTES = 1 << 20;
const D50_WHITE: WhitePoint = [0.9642, 1, 0.8249];
const DEFAULT_LAB_RANGE: readonly number[] = [-100, 100, -100, 100];
const LAB_LIGHTNESS_RANGE: readonly number[] = [0, 100];
const IDENTITY_MATRIX: readonly number[] = [1, 0, 0, 0, 1, 0, 0, 0, 1];

const cache = new WeakMap<PdfArray, CachedSpace>();

export function resolveColorSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
): ColorSpaceResolution {
  try {
    return parse({ document, resources, active: new Set() }, object, 0);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return { kind: 'unsupported', problem: error.message };
  }
}

function parse(state: ParseState, object: PdfObject, depth: number): Parsed {
  if (depth >= MAX_COLOR_SPACE_DEPTH) {
    throw new PdfError('Demasiados niveles en el espacio de color');
  }
  const value = state.document.resolve(object);
  if (value !== null && typeof value === 'object' && value.kind === 'name') {
    return parseName(state, value.value, depth);
  }
  if (!isArray(value)) throw new PdfError('El espacio de color no es válido');
  const cached = cache.get(value);
  if (cached !== undefined && cached.resources === state.resources) {
    if (cached.outcome instanceof PdfError) throw cached.outcome;
    return cached.outcome;
  }
  if (state.active.has(value)) throw new PdfError('Ciclo en la definición de un espacio de color');
  state.active.add(value);
  try {
    const parsed = parseArray(state, value, depth);
    cache.set(value, { resources: state.resources, outcome: parsed });
    return parsed;
  } catch (error) {
    if (error instanceof PdfError && depth <= NAMED_DEPTH) {
      cache.set(value, { resources: state.resources, outcome: error });
    }
    throw error;
  } finally {
    state.active.delete(value);
  }
}

function parseName(state: ParseState, name: string, depth: number): Parsed {
  const device = deviceColorSpace(name);
  if (device !== undefined) return supported(device);
  if (name === 'Pattern') return { kind: 'pattern', base: undefined };
  const missing = `No se encontró el espacio de color /${name} en los recursos`;
  const entry = state.resources?.entries.get('ColorSpace');
  if (entry === undefined) throw new PdfError(missing);
  const colorSpaces = asDictionary(state.document.resolve(entry));
  if (colorSpaces === undefined) {
    throw new PdfError('El diccionario /ColorSpace de los recursos no es válido');
  }
  const named = colorSpaces.entries.get(name);
  if (named === undefined) throw new PdfError(missing);
  return parse(state, named, depth + 1);
}

function parseArray(state: ParseState, array: PdfArray, depth: number): Parsed {
  const familyItem = array.items[0];
  if (familyItem === undefined) throw new PdfError('El espacio de color está vacío');
  const family = state.document.resolve(familyItem);
  if (family === null || typeof family !== 'object' || family.kind !== 'name') {
    throw new PdfError('El espacio de color no tiene nombre de familia');
  }
  if (family.value === 'Pattern') return parsePattern(state, array, depth);
  const device = deviceColorSpace(family.value);
  if (device !== undefined) return supported(device);
  switch (family.value) {
    case 'CalGray':
      return supported(parseCalGray(state.document, array.items[1]));
    case 'CalRGB':
      return supported(parseCalRgb(state.document, array.items[1]));
    case 'Lab':
      return supported(parseLab(state.document, array.items[1]));
    case 'ICCBased':
      return supported(parseIccBased(state, array.items[1], depth));
    case 'Indexed':
      return supported(withFamily('Indexed', () => parseIndexed(state, array, depth)));
    case 'Separation':
    case 'DeviceN':
      return supported(withFamily(family.value, () => parseTint(state, array, depth)));
    default:
      throw new PdfError(`Espacio de color no admitido: /${family.value}`);
  }
}

function withFamily(family: string, build: () => ColorSpace): ColorSpace {
  try {
    return build();
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    throw new PdfError(`Espacio de color no admitido: /${family}: ${error.message}`, undefined, {
      cause: error,
    });
  }
}

function parsePattern(state: ParseState, array: PdfArray, depth: number): Parsed {
  const baseItem = array.items[1];
  if (baseItem === undefined) return { kind: 'pattern', base: undefined };
  let base: Parsed;
  try {
    base = parse(state, baseItem, depth + 1);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    throw new PdfError(`Espacio base de /Pattern no admitido: ${error.message}`, undefined, {
      cause: error,
    });
  }
  if (base.kind === 'pattern') {
    throw new PdfError('No se admite /Pattern como espacio base de /Pattern');
  }
  return { kind: 'pattern', base: base.space };
}

function parseSpace(state: ParseState, object: PdfObject | undefined, depth: number): ColorSpace {
  if (object === undefined) throw new PdfError('Falta un espacio de color');
  const parsed = parse(state, object, depth + 1);
  if (parsed.kind === 'pattern') throw new PdfError('No se admite /Pattern como base');
  return parsed.space;
}

function parseCalGray(document: CosDocument, object: PdfObject | undefined): ColorSpace {
  const dictionary = readDictionary(document, object);
  const white = readWhitePoint(document, dictionary);
  if (dictionary === undefined || white === undefined) return DEVICE_GRAY;
  const entry = dictionary.entries.get('Gamma');
  const gamma = entry === undefined ? 1 : document.resolve(entry);
  return {
    kind: 'cal-gray',
    components: 1,
    ranges: unitRanges(1),
    gamma: typeof gamma === 'number' && gamma > 0 ? gamma : 1,
    white,
    toLinear: adaptationToSrgb(white),
  };
}

function parseCalRgb(document: CosDocument, object: PdfObject | undefined): ColorSpace {
  const dictionary = readDictionary(document, object);
  const white = readWhitePoint(document, dictionary);
  if (dictionary === undefined || white === undefined) return DEVICE_RGB;
  const gamma = readOptionalEntry(document, dictionary, 'Gamma', 3) ?? [1, 1, 1];
  const matrix = readOptionalEntry(document, dictionary, 'Matrix', 9) ?? IDENTITY_MATRIX;
  return {
    kind: 'cal-rgb',
    components: 3,
    ranges: unitRanges(3),
    gamma: Float64Array.from(gamma, (value) => (value > 0 ? value : 1)),
    matrix: Float64Array.from(matrix),
    toLinear: adaptationToSrgb(white),
  };
}

function parseLab(document: CosDocument, object: PdfObject | undefined): ColorSpace {
  const dictionary = readDictionary(document, object);
  const white = readWhitePoint(document, dictionary) ?? D50_WHITE;
  const range =
    dictionary === undefined
      ? undefined
      : readOptionalEntry(document, dictionary, 'Range', DEFAULT_LAB_RANGE.length);
  return labSpace(white, range ?? DEFAULT_LAB_RANGE);
}

function labSpace(white: WhitePoint, range: readonly number[]): ColorSpace {
  return {
    kind: 'lab',
    components: 3,
    ranges: Float64Array.from([...LAB_LIGHTNESS_RANGE, ...range]),
    white,
    toLinear: adaptationToSrgb(white),
  };
}

function parseIccBased(
  state: ParseState,
  object: PdfObject | undefined,
  depth: number,
): ColorSpace {
  if (object === undefined) throw new PdfError('Falta el perfil en /ICCBased');
  const profile = state.document.resolve(object);
  const dictionary =
    profile !== null && typeof profile === 'object' && profile.kind === 'stream'
      ? profile.dictionary
      : asDictionary(profile);
  if (dictionary === undefined) throw new PdfError('El perfil de /ICCBased no es válido');
  const entry = dictionary.entries.get('N');
  const count = entry === undefined ? undefined : state.document.resolve(entry);
  const device = [DEVICE_GRAY, DEVICE_RGB, DEVICE_CMYK].find((space) => space.components === count);
  const alternate = readIccAlternate(state, dictionary, depth);
  if (alternate !== undefined && (device === undefined || alternate.components === count)) {
    return alternate;
  }
  if (device !== undefined) return device;
  if (entry === undefined) throw new PdfError('Falta /N en el perfil de /ICCBased');
  if (typeof count !== 'number') throw new PdfError('/N del perfil de /ICCBased no es un número');
  throw new PdfError(`/ICCBased con /N ${count} no admitido`);
}

function readIccAlternate(
  state: ParseState,
  dictionary: PdfDictionary,
  depth: number,
): ColorSpace | undefined {
  const entry = dictionary.entries.get('Alternate');
  if (entry === undefined) return undefined;
  let space: ColorSpace;
  try {
    space = parseSpace(state, entry, depth);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return undefined;
  }
  if (space.kind === 'indexed' || space.kind === 'tint' || space.kind === 'none') return undefined;
  if (space.kind !== 'lab') return space;
  const range = readOptionalEntry(state.document, dictionary, 'Range', 6);
  return range === undefined ? space : labSpace(space.white, range.slice(2));
}

function parseIndexed(state: ParseState, array: PdfArray, depth: number): ColorSpace {
  const base = parseSpace(state, array.items[1], depth);
  if (base.kind === 'indexed') throw new PdfError('No se admite /Indexed como base');
  const highest = state.document.resolve(array.items[2] ?? null);
  if (typeof highest !== 'number' || !Number.isFinite(highest)) {
    throw new PdfError('/hival no es un número');
  }
  const hival = Math.min(MAX_HIVAL, Math.max(0, Math.round(highest)));
  const lookup = readLookup(state.document, array.items[3]);
  if (base.kind === 'none') return base;
  const table = new Float64Array((hival + 1) * base.components);
  for (let index = 0; index < table.length; index++) {
    const channel = index % base.components;
    const low = base.ranges[2 * channel] ?? 0;
    const high = base.ranges[2 * channel + 1] ?? 1;
    table[index] = low + ((lookup[index] ?? 0) / 255) * (high - low);
  }
  const palette = new Float64Array((hival + 1) * 3);
  for (let index = 0; index <= hival; index++) {
    writeRgb(base, table.subarray(index * base.components), palette.subarray(index * 3));
  }
  return {
    kind: 'indexed',
    components: 1,
    ranges: Float64Array.of(0, hival),
    base,
    table,
    palette,
  };
}

function readLookup(document: CosDocument, object: PdfObject | undefined): Uint8Array {
  const value = document.resolve(object ?? null);
  if (value !== null && typeof value === 'object') {
    if (value.kind === 'string') return value.bytes;
    if (value.kind === 'stream') return document.readStream(value, MAX_LOOKUP_BYTES);
  }
  throw new PdfError('La tabla no es una cadena ni un stream');
}

function parseTint(state: ParseState, array: PdfArray, depth: number): ColorSpace {
  const colorants = readColorants(state.document, array.items[1]);
  const components = colorants.length;
  if (colorants.every((name) => name === 'None')) {
    return { kind: 'none', components, ranges: unitRanges(components) };
  }
  const alternate = parseSpace(state, array.items[2], depth);
  if (alternate.kind === 'indexed' || alternate.kind === 'tint' || alternate.kind === 'none') {
    throw new PdfError('El espacio alternativo no es válido');
  }
  const functionObject = array.items[3];
  if (functionObject === undefined) throw new PdfError('Falta la función de tinte');
  const transform = compileFunction(state.document, functionObject);
  if (transform.inputCount !== components || transform.outputCount !== alternate.components) {
    throw new PdfError('La función de tinte no tiene la aridad esperada');
  }
  return {
    kind: 'tint',
    components,
    ranges: unitRanges(components),
    alternate,
    transform,
    tints: new Float64Array(components),
    outputs: new Float64Array(alternate.components),
  };
}

function readColorants(document: CosDocument, object: PdfObject | undefined): string[] {
  const value = document.resolve(object ?? null);
  const items = isArray(value) ? value.items : [value];
  if (items.length === 0 || items.length > MAX_COLOR_COMPONENTS) {
    throw new PdfError(`El número de tintas no es válido: ${items.length}`);
  }
  return items.map((item) => {
    const name = document.resolve(item);
    if (name === null || typeof name !== 'object' || name.kind !== 'name') {
      throw new PdfError('Una tinta no tiene nombre');
    }
    return name.value;
  });
}

function readDictionary(
  document: CosDocument,
  object: PdfObject | undefined,
): PdfDictionary | undefined {
  return object === undefined ? undefined : asDictionary(document.resolve(object));
}

function readWhitePoint(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
): WhitePoint | undefined {
  if (dictionary === undefined) return undefined;
  const [x, y, z] = readOptionalEntry(document, dictionary, 'WhitePoint', 3) ?? [];
  if (x === undefined || y === undefined || z === undefined) return undefined;
  return x > 0 && y > 0 && z > 0 ? [x, y, z] : undefined;
}

function readOptionalEntry(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  length: number,
): number[] | undefined {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  try {
    const numbers = readNumbersArray(document, entry, `/${key}`);
    return numbers.length === length ? numbers : undefined;
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return undefined;
  }
}

function deviceColorSpace(name: string): ColorSpace | undefined {
  switch (name) {
    case 'DeviceGray':
      return DEVICE_GRAY;
    case 'DeviceRGB':
      return DEVICE_RGB;
    case 'DeviceCMYK':
      return DEVICE_CMYK;
    default:
      return undefined;
  }
}

function supported(space: ColorSpace): Parsed {
  return { kind: 'supported', space };
}

function isArray(value: PdfObject): value is PdfArray {
  return value !== null && typeof value === 'object' && value.kind === 'array';
}
