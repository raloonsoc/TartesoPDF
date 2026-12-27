import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import type { Color } from './draw-target.ts';

export type SupportedColorSpace = 'gray' | 'rgb' | 'cmyk';
export type ActiveColorSpace = SupportedColorSpace | 'pattern' | 'unsupported';

export type ColorSpaceResolution =
  | { readonly kind: 'supported'; readonly space: SupportedColorSpace }
  | { readonly kind: 'pattern'; readonly base: SupportedColorSpace | undefined }
  | { readonly kind: 'unsupported'; readonly problem: string };

export const BLACK_COLOR: Color = { red: 0, green: 0, blue: 0 };

const CHANNEL_MAX = 255;
const MAX_COMPONENT = 1;
const MIN_COMPONENT = 0;

export function colorComponentCount(space: SupportedColorSpace): number {
  switch (space) {
    case 'gray':
      return 1;
    case 'rgb':
      return 3;
    case 'cmyk':
      return 4;
  }
}

export function colorFromComponents(space: SupportedColorSpace, components: Float64Array): Color {
  switch (space) {
    case 'gray':
      return grayColor(components[0] ?? 0);
    case 'rgb':
      return rgbColor(components[0] ?? 0, components[1] ?? 0, components[2] ?? 0);
    case 'cmyk':
      return cmykColor(
        components[0] ?? 0,
        components[1] ?? 0,
        components[2] ?? 0,
        components[3] ?? 0,
      );
  }
}

export type ImageColorSpaceResolution =
  | { readonly kind: 'supported'; readonly space: SupportedColorSpace; readonly components: number }
  | { readonly kind: 'unsupported'; readonly problem: string };

const MAX_COLOR_SPACE_DEPTH = 8;

export function resolveImageColorSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
): ImageColorSpaceResolution {
  return resolveImageColorSpaceAt(document, resources, object, 0);
}

function resolveImageColorSpaceAt(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
  depth: number,
): ImageColorSpaceResolution {
  if (depth >= MAX_COLOR_SPACE_DEPTH) {
    return {
      kind: 'unsupported',
      problem: 'Demasiados niveles en el espacio de color de la imagen',
    };
  }
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') {
    return { kind: 'unsupported', problem: 'El espacio de color de la imagen no es válido' };
  }
  if (value.kind === 'name') {
    const direct = deviceColorSpace(value.value);
    if (direct !== undefined) return supportedImageSpace(direct);
    if (resources === undefined) {
      return {
        kind: 'unsupported',
        problem: `No se encontró el espacio de color /${value.value} en los recursos`,
      };
    }
    const colorSpacesEntry = resources.entries.get('ColorSpace');
    if (colorSpacesEntry === undefined) {
      return {
        kind: 'unsupported',
        problem: `No se encontró el espacio de color /${value.value} en los recursos`,
      };
    }
    const colorSpaces = asDictionary(document.resolve(colorSpacesEntry));
    if (colorSpaces === undefined) {
      return {
        kind: 'unsupported',
        problem: 'El diccionario /ColorSpace de los recursos no es válido',
      };
    }
    const entry = colorSpaces.entries.get(value.value);
    if (entry === undefined) {
      return {
        kind: 'unsupported',
        problem: `No se encontró el espacio de color /${value.value} en los recursos`,
      };
    }
    return resolveImageColorSpaceAt(document, resources, entry, depth + 1);
  }
  if (value.kind !== 'array') {
    return { kind: 'unsupported', problem: 'El espacio de color de la imagen no es válido' };
  }
  const familyItem = value.items[0];
  if (familyItem === undefined) {
    return { kind: 'unsupported', problem: 'El espacio de color de la imagen está vacío' };
  }
  const family = document.resolve(familyItem);
  if (family === null || typeof family !== 'object' || family.kind !== 'name') {
    return { kind: 'unsupported', problem: 'El espacio de color de la imagen no tiene familia' };
  }
  if (family.value === 'Indexed') {
    return {
      kind: 'unsupported',
      problem: 'El espacio de color /Indexed todavía no se admite en imágenes',
    };
  }
  const resolved = resolveColorSpaceObject(document, value, 0);
  if (resolved.kind !== 'supported') {
    return resolved.kind === 'pattern'
      ? { kind: 'unsupported', problem: 'El espacio /Pattern no se admite en imágenes' }
      : resolved;
  }
  return supportedImageSpace(resolved.space);
}

function supportedImageSpace(space: SupportedColorSpace): ImageColorSpaceResolution {
  return { kind: 'supported', space, components: colorComponentCount(space) };
}

export function resolveColorSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
): ColorSpaceResolution {
  const direct = deviceColorSpace(name);
  if (direct !== undefined) return { kind: 'supported', space: direct };
  if (name === 'Pattern') return { kind: 'pattern', base: undefined };
  if (resources === undefined) {
    return unsupported(`No se encontró el espacio de color /${name} en los recursos`);
  }
  const colorSpacesEntry = resources.entries.get('ColorSpace');
  if (colorSpacesEntry === undefined) {
    return unsupported(`No se encontró el espacio de color /${name} en los recursos`);
  }
  const colorSpaces = asDictionary(document.resolve(colorSpacesEntry));
  if (colorSpaces === undefined) {
    return unsupported('El diccionario /ColorSpace de los recursos no es válido');
  }
  const entry = colorSpaces.entries.get(name);
  if (entry === undefined) {
    return unsupported(`No se encontró el espacio de color /${name} en los recursos`);
  }
  return resolveColorSpaceObject(document, entry, 0);
}

export function resolveColorSpaceValue(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
): ColorSpaceResolution {
  const value = document.resolve(object);
  if (value !== null && typeof value === 'object' && value.kind === 'name') {
    return resolveColorSpace(document, resources, value.value);
  }
  return resolveColorSpaceObject(document, value, 0);
}

function resolveColorSpaceObject(
  document: CosDocument,
  object: PdfObject,
  depth: number,
): ColorSpaceResolution {
  if (depth >= MAX_COLOR_SPACE_DEPTH) {
    return unsupported('Demasiados niveles en el espacio de color');
  }
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') {
    return unsupported('El espacio de color de los recursos no es válido');
  }
  if (value.kind === 'name') {
    const device = deviceColorSpace(value.value);
    if (device !== undefined) return { kind: 'supported', space: device };
    if (value.value === 'Pattern') return { kind: 'pattern', base: undefined };
    return unsupported(`Espacio de color no admitido: /${value.value}`);
  }
  if (value.kind !== 'array') {
    return unsupported('El espacio de color de los recursos no es válido');
  }
  const familyItem = value.items[0];
  if (familyItem === undefined) return unsupported('El espacio de color está vacío');
  const family = document.resolve(familyItem);
  if (family === null || typeof family !== 'object' || family.kind !== 'name') {
    return unsupported('El espacio de color no tiene nombre de familia');
  }
  switch (family.value) {
    case 'DeviceGray':
    case 'CalGray':
      return { kind: 'supported', space: 'gray' };
    case 'DeviceRGB':
    case 'CalRGB':
      return { kind: 'supported', space: 'rgb' };
    case 'DeviceCMYK':
      return { kind: 'supported', space: 'cmyk' };
    case 'ICCBased':
      return resolveIccBased(document, value.items[1]);
    case 'Pattern': {
      const baseItem = value.items[1];
      if (baseItem === undefined) return { kind: 'pattern', base: undefined };
      const base = resolveColorSpaceObject(document, baseItem, depth + 1);
      if (base.kind !== 'supported') {
        return unsupported(
          base.kind === 'unsupported'
            ? `Espacio base de /Pattern no admitido: ${base.problem}`
            : 'No se admite /Pattern como espacio base de /Pattern',
        );
      }
      return { kind: 'pattern', base: base.space };
    }
    default:
      return unsupported(`Espacio de color no admitido: /${family.value}`);
  }
}

function resolveIccBased(
  document: CosDocument,
  profileObject: PdfObject | undefined,
): ColorSpaceResolution {
  if (profileObject === undefined) return unsupported('Falta el perfil en /ICCBased');
  const profile = document.resolve(profileObject);
  if (profile === null || typeof profile !== 'object') {
    return unsupported('El perfil de /ICCBased no es válido');
  }
  let dictionary: PdfDictionary;
  if (profile.kind === 'stream') dictionary = profile.dictionary;
  else if (profile.kind === 'dictionary') dictionary = profile;
  else return unsupported('El perfil de /ICCBased no es válido');
  return resolveIccComponents(document, dictionary);
}

function resolveIccComponents(
  document: CosDocument,
  dictionary: PdfDictionary,
): ColorSpaceResolution {
  const nEntry = dictionary.entries.get('N');
  if (nEntry === undefined) return unsupported('Falta /N en el perfil de /ICCBased');
  const components = document.resolve(nEntry);
  if (typeof components !== 'number') {
    return unsupported('/N del perfil de /ICCBased no es un número');
  }
  switch (components) {
    case 1:
      return { kind: 'supported', space: 'gray' };
    case 3:
      return { kind: 'supported', space: 'rgb' };
    case 4:
      return { kind: 'supported', space: 'cmyk' };
    default:
      return unsupported(`/ICCBased con /N ${components} no admitido`);
  }
}

function grayColor(level: number): Color {
  const channel = toChannel(clampUnit(level));
  return { red: channel, green: channel, blue: channel };
}

function rgbColor(red: number, green: number, blue: number): Color {
  return {
    red: toChannel(clampUnit(red)),
    green: toChannel(clampUnit(green)),
    blue: toChannel(clampUnit(blue)),
  };
}

function cmykColor(cyan: number, magenta: number, yellow: number, black: number): Color {
  const c = clampUnit(cyan);
  const m = clampUnit(magenta);
  const y = clampUnit(yellow);
  const k = clampUnit(black);
  return {
    red: toChannel(1 - Math.min(MAX_COMPONENT, c + k)),
    green: toChannel(1 - Math.min(MAX_COMPONENT, m + k)),
    blue: toChannel(1 - Math.min(MAX_COMPONENT, y + k)),
  };
}

function clampUnit(value: number): number {
  if (!(value > MIN_COMPONENT)) return MIN_COMPONENT;
  if (value > MAX_COMPONENT) return MAX_COMPONENT;
  return value;
}

function toChannel(value: number): number {
  return Math.round(value * CHANNEL_MAX);
}

function deviceColorSpace(name: string): SupportedColorSpace | undefined {
  switch (name) {
    case 'DeviceGray':
      return 'gray';
    case 'DeviceRGB':
      return 'rgb';
    case 'DeviceCMYK':
      return 'cmyk';
    default:
      return undefined;
  }
}

function unsupported(problem: string): ColorSpaceResolution {
  return { kind: 'unsupported', problem };
}
