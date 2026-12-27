import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { parseCalGray, parseCalRgb, parseLab } from './cie-space-parse.ts';
import {
  type ColorSpace,
  DEVICE_CMYK,
  DEVICE_GRAY,
  DEVICE_RGB,
  DIRECT_CMYK,
  MAX_COLOR_COMPONENTS,
  unitRanges,
} from './color-space.ts';
import { iccColorSpace } from './icc-space.ts';
import { createIndexedSpace } from './indexed-color-space.ts';
import { compileFunction } from './pdf-function.ts';
import { pageScope, reportPageProblem, usesDirectCmyk } from './page-scope.ts';

export type ColorSpaceResolution =
  | { readonly kind: 'supported'; readonly space: ColorSpace }
  | { readonly kind: 'pattern'; readonly base: ColorSpace | undefined }
  | { readonly kind: 'unsupported'; readonly problem: string };

type Parsed = Exclude<ColorSpaceResolution, { kind: 'unsupported' }>;

type ParseState = {
  readonly document: CosDocument;
  readonly resources: PdfDictionary | undefined;
  readonly active: Set<PdfArray>;
  readonly remap: boolean;
};

type CachedSpace = {
  readonly resources: PdfDictionary | undefined;
  readonly remap: boolean;
  readonly outcome: Parsed | PdfError;
};

const MAX_COLOR_SPACE_DEPTH = 8;
const NAMED_DEPTH = 1;

const caches = new WeakMap<object, WeakMap<PdfArray, CachedSpace>>();

export function resolveColorSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
  remap = true,
): ColorSpaceResolution {
  try {
    return parse({ document, resources, active: new Set(), remap }, object, 0);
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
  const cache = scopedCache(state.document);
  const cached = cache.get(value);
  if (
    cached !== undefined &&
    cached.resources === state.resources &&
    cached.remap === state.remap
  ) {
    if (cached.outcome instanceof PdfError) throw cached.outcome;
    return cached.outcome;
  }
  if (state.active.has(value)) throw new PdfError('Ciclo en la definición de un espacio de color');
  state.active.add(value);
  try {
    const parsed = parseArray(state, value, depth);
    cache.set(value, { resources: state.resources, remap: state.remap, outcome: parsed });
    return parsed;
  } catch (error) {
    if (error instanceof PdfError && depth <= NAMED_DEPTH) {
      cache.set(value, { resources: state.resources, remap: state.remap, outcome: error });
    }
    throw error;
  } finally {
    state.active.delete(value);
  }
}

function scopedCache(document: CosDocument): WeakMap<PdfArray, CachedSpace> {
  const scope = pageScope(document);
  let cache = caches.get(scope);
  if (cache === undefined) {
    cache = new WeakMap();
    caches.set(scope, cache);
  }
  return cache;
}

function parseName(state: ParseState, name: string, depth: number): Parsed {
  const device = deviceColorSpace(state.document, name);
  if (device !== undefined) return supported(remapDevice(state, name, device, depth));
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

function remapDevice(
  state: ParseState,
  name: string,
  device: ColorSpace,
  depth: number,
): ColorSpace {
  if (!state.remap) return device;
  const key = `Default${name.slice('Device'.length)}`;
  let problem: string;
  try {
    const listed = state.resources?.entries.get('ColorSpace') ?? null;
    const entry = asDictionary(state.document.resolve(listed))?.entries.get(key);
    if (entry === undefined) return device;
    const parsed = parse({ ...state, remap: false }, entry, depth + 1);
    if (parsed.kind === 'supported' && canReplace(parsed.space, device)) {
      return passingDeviceValues(parsed.space);
    }
    problem = 'no es compatible con el espacio de dispositivo';
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    problem = error.message;
  }
  reportPageProblem(state.document, `Se ignora /${key}: ${problem}`);
  return device;
}

function canReplace(space: ColorSpace, device: ColorSpace): boolean {
  if (space.kind === 'lab' || space.kind === 'indexed') return false;
  return space.components === device.components;
}

function passingDeviceValues(space: ColorSpace): ColorSpace {
  if (space.ranges.every((bound, index) => bound === index % 2)) return space;
  const { components } = space;
  return {
    kind: 'icc',
    components,
    ranges: unitRanges(components),
    alternate: space,
    clipped: new Float64Array(components),
  };
}

function parseArray(state: ParseState, array: PdfArray, depth: number): Parsed {
  const familyItem = array.items[0];
  if (familyItem === undefined) throw new PdfError('El espacio de color está vacío');
  const family = state.document.resolve(familyItem);
  if (family === null || typeof family !== 'object' || family.kind !== 'name') {
    throw new PdfError('El espacio de color no tiene nombre de familia');
  }
  if (family.value === 'Pattern') return parsePattern(state, array, depth);
  const device = deviceColorSpace(state.document, family.value);
  if (device !== undefined) return supported(remapDevice(state, family.value, device, depth));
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
  const devices = [DEVICE_GRAY, DEVICE_RGB, deviceCmyk(state.document)];
  const device = devices.find((space) => space.components === count);
  const declared = readIccAlternate(state, dictionary, depth);
  const matches = device === undefined || declared?.components === count;
  const alternate = (matches ? declared : undefined) ?? device;
  if (alternate !== undefined) {
    return iccColorSpace(state.document, profile, dictionary, alternate);
  }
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
    space = parseSpace({ ...state, remap: false }, entry, depth);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return undefined;
  }
  if (space.kind === 'indexed' || space.kind === 'tint' || space.kind === 'none') return undefined;
  return space;
}

function parseIndexed(state: ParseState, array: PdfArray, depth: number): ColorSpace {
  const base = parseSpace(state, array.items[1], depth);
  if (base.kind === 'indexed') throw new PdfError('No se admite /Indexed como base');
  const highest = state.document.resolve(array.items[2] ?? null);
  if (typeof highest !== 'number' || !Number.isFinite(highest)) {
    throw new PdfError('/hival no es un número');
  }
  return createIndexedSpace(state.document, base, highest, array.items[3]);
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

export function deviceCmyk(document: CosDocument): ColorSpace {
  return usesDirectCmyk(document) ? DIRECT_CMYK : DEVICE_CMYK;
}

function deviceColorSpace(document: CosDocument, name: string): ColorSpace | undefined {
  switch (name) {
    case 'DeviceGray':
      return DEVICE_GRAY;
    case 'DeviceRGB':
      return DEVICE_RGB;
    case 'DeviceCMYK':
      return deviceCmyk(document);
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
