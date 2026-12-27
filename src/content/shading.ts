import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import {
  CHANNEL_MAX,
  type ColorSpace,
  colorFromComponents,
  toChannel,
  writeRgb,
} from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { Color } from './draw-target.ts';
import type { FormBBox } from './form-geometry.ts';
import { IDENTITY, invert, type Matrix } from './matrix.ts';
import { type CompiledFunction, compileFunction } from './pdf-function.ts';

type ShadingKind = 'function' | 'axial' | 'radial';

export type Shading = {
  readonly kind: ShadingKind;
  readonly colorSpace: ColorSpace;
  readonly rgb: Float64Array;
  readonly background: Color | undefined;
  readonly bbox: FormBBox | undefined;
  readonly function: CompiledFunction;
  readonly matrix: Matrix;
  readonly inverseMatrix: Matrix | undefined;
  readonly domain: Float64Array;
  readonly coords: Float64Array;
  readonly extend: readonly [boolean, boolean];
  readonly inputs: Float64Array;
  readonly outputs: Float64Array;
};

export function resolveNamedShading(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
): Shading {
  if (resources === undefined) {
    throw new PdfError(`La página no tiene recursos para el sombreado /${name}`);
  }
  const shadingEntry = resources.entries.get('Shading');
  if (shadingEntry === undefined) {
    throw new PdfError(`No hay /Shading en los recursos para /${name}`);
  }
  const shadings = asDictionary(document.resolve(shadingEntry));
  if (shadings === undefined) {
    throw new PdfError('Se esperaba un diccionario en /Shading de los recursos');
  }
  const entry = shadings.entries.get(name);
  if (entry === undefined) {
    throw new PdfError(`No existe el sombreado /${name} en los recursos`);
  }
  return resolveShading(document, resources, entry);
}

export function resolveShading(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
): Shading {
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') {
    throw new PdfError('El sombreado no es un diccionario');
  }
  let dictionary: PdfDictionary;
  if (value.kind === 'dictionary') dictionary = value;
  else if (value.kind === 'stream') dictionary = value.dictionary;
  else throw new PdfError('El sombreado no es un diccionario');

  const shadingType = requireNumber(document, dictionary, 'ShadingType', 'sombreado');
  if (!Number.isInteger(shadingType)) {
    throw new PdfError('El /ShadingType del sombreado no es entero');
  }
  if (shadingType !== 1 && shadingType !== 2 && shadingType !== 3) {
    throw new PdfError(`Sombreado de tipo ${shadingType} no admitido`);
  }
  const colorSpaceEntry = dictionary.entries.get('ColorSpace');
  if (colorSpaceEntry === undefined) throw new PdfError('El sombreado no tiene /ColorSpace');
  const colorSpaceResolution = resolveColorSpace(document, resources, colorSpaceEntry);
  if (colorSpaceResolution.kind !== 'supported') {
    const reason =
      colorSpaceResolution.kind === 'unsupported'
        ? colorSpaceResolution.problem
        : 'no se admite un espacio /Pattern en un sombreado';
    throw new PdfError(`Espacio de color del sombreado no admitido: ${reason}`);
  }
  const colorSpace = colorSpaceResolution.space;
  if (colorSpace.kind === 'indexed') {
    throw new PdfError('Espacio de color del sombreado no admitido: /Indexed con /Function');
  }
  const componentCount = colorSpace.components;

  const background = readBackground(document, dictionary, colorSpace, componentCount);
  const bbox = readBBox(document, dictionary);
  const functionEntry = dictionary.entries.get('Function');
  if (functionEntry === undefined) throw new PdfError('El sombreado no tiene /Function');
  const fn = compileFunction(document, functionEntry);

  if (shadingType === 1) {
    const domain = readDomain4(document, dictionary);
    const matrix = readMatrix(document, dictionary, 'Matrix');
    const inverseMatrix = invert(matrix);
    if (inverseMatrix === undefined) {
      throw new PdfError('La matriz del sombreado type 1 es singular');
    }
    if (fn.inputCount !== 2 || fn.outputCount !== componentCount) {
      throw new PdfError('La función del sombreado type 1 no tiene la aridad esperada');
    }
    return {
      kind: 'function',
      colorSpace,
      rgb: new Float64Array(3),
      background,
      bbox,
      function: fn,
      matrix,
      inverseMatrix,
      domain,
      coords: new Float64Array(0),
      extend: [false, false],
      inputs: new Float64Array(2),
      outputs: new Float64Array(componentCount),
    };
  }

  const extend = readExtend(document, dictionary);
  const domain = readDomain2(document, dictionary);
  if (shadingType === 2) {
    const coords = readCoords(document, dictionary, 4);
    if (fn.inputCount !== 1 || fn.outputCount !== componentCount) {
      throw new PdfError('La función del sombreado axial no tiene la aridad esperada');
    }
    return {
      kind: 'axial',
      colorSpace,
      rgb: new Float64Array(3),
      background,
      bbox,
      function: fn,
      matrix: IDENTITY,
      inverseMatrix: IDENTITY,
      domain,
      coords,
      extend,
      inputs: new Float64Array(1),
      outputs: new Float64Array(componentCount),
    };
  }
  const coords = readCoords(document, dictionary, 6);
  if ((coords[2] ?? 0) < 0 || (coords[5] ?? 0) < 0) {
    throw new PdfError('Los radios del sombreado radial no pueden ser negativos');
  }
  if (fn.inputCount !== 1 || fn.outputCount !== componentCount) {
    throw new PdfError('La función del sombreado radial no tiene la aridad esperada');
  }
  return {
    kind: 'radial',
    colorSpace,
    rgb: new Float64Array(3),
    background,
    bbox,
    function: fn,
    matrix: IDENTITY,
    inverseMatrix: IDENTITY,
    domain,
    coords,
    extend,
    inputs: new Float64Array(1),
    outputs: new Float64Array(componentCount),
  };
}

export function sampleShading(
  shading: Shading,
  x: number,
  y: number,
  out: Float64Array,
  allowBackground: boolean,
): boolean {
  const bbox = shading.bbox;
  if (bbox !== undefined && (x < bbox.left || x > bbox.right || y < bbox.bottom || y > bbox.top)) {
    return clearSample(out);
  }
  if (shading.kind === 'function') {
    return sampleFunctionShading(shading, x, y, out, allowBackground);
  }
  if (shading.kind === 'axial') {
    return sampleAxialShading(shading, x, y, out, allowBackground);
  }
  return sampleRadialShading(shading, x, y, out, allowBackground);
}

function sampleFunctionShading(
  shading: Shading,
  x: number,
  y: number,
  out: Float64Array,
  allowBackground: boolean,
): boolean {
  const inverse = shading.inverseMatrix;
  if (inverse === undefined) return clearSample(out);
  const u = inverse.a * x + inverse.c * y + inverse.e;
  const v = inverse.b * x + inverse.d * y + inverse.f;
  const minX = shading.domain[0] ?? 0;
  const maxX = shading.domain[1] ?? 1;
  const minY = shading.domain[2] ?? 0;
  const maxY = shading.domain[3] ?? 1;
  if (u < minX || u > maxX || v < minY || v > maxY) {
    return backgroundSample(shading, allowBackground, out);
  }
  const inputs = shading.inputs;
  inputs[0] = u;
  inputs[1] = v;
  return evaluateColor(shading, out);
}

function sampleAxialShading(
  shading: Shading,
  x: number,
  y: number,
  out: Float64Array,
  allowBackground: boolean,
): boolean {
  const coords = shading.coords;
  const x0 = coords[0] ?? 0;
  const y0 = coords[1] ?? 0;
  const x1 = coords[2] ?? 0;
  const y1 = coords[3] ?? 0;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy;
  if (!(lengthSquared > 0)) return backgroundSample(shading, allowBackground, out);
  const axis = (dx * (x - x0) + dy * (y - y0)) / lengthSquared;
  const t0 = shading.domain[0] ?? 0;
  const t1 = shading.domain[1] ?? 1;
  let parameter: number;
  if (axis < 0) {
    if (!shading.extend[0]) return backgroundSample(shading, allowBackground, out);
    parameter = t0;
  } else if (axis > 1) {
    if (!shading.extend[1]) return backgroundSample(shading, allowBackground, out);
    parameter = t1;
  } else {
    parameter = t0 + (t1 - t0) * axis;
  }
  shading.inputs[0] = parameter;
  return evaluateColor(shading, out);
}

function sampleRadialShading(
  shading: Shading,
  x: number,
  y: number,
  out: Float64Array,
  allowBackground: boolean,
): boolean {
  const coords = shading.coords;
  const x0 = coords[0] ?? 0;
  const y0 = coords[1] ?? 0;
  const r0 = coords[2] ?? 0;
  const x1 = coords[3] ?? 0;
  const y1 = coords[4] ?? 0;
  const r1 = coords[5] ?? 0;
  if (r0 === 0 && r1 === 0) return clearSample(out);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dr = r1 - r0;
  const qx = x - x0;
  const qy = y - y0;
  let s: number;
  if (dx === 0 && dy === 0) {
    if (dr === 0) return clearSample(out);
    s = (Math.hypot(qx, qy) - r0) / dr;
  } else {
    const a = dx * dx + dy * dy - dr * dr;
    const b = -2 * (qx * dx + qy * dy + r0 * dr);
    const c = qx * qx + qy * qy - r0 * r0;
    const scale = Math.max(dx * dx + dy * dy, dr * dr, 1);
    if (Math.abs(a) <= 1e-12 * scale) {
      if (Math.abs(b) <= 1e-12 * scale) return clearSample(out);
      s = -c / b;
    } else {
      const discriminant = b * b - 4 * a * c;
      if (discriminant < 0) return backgroundSample(shading, allowBackground, out);
      const root = Math.sqrt(discriminant);
      const first = (-b - root) / (2 * a);
      const second = (-b + root) / (2 * a);
      s = Math.max(first, second);
    }
  }
  const t0 = shading.domain[0] ?? 0;
  const t1 = shading.domain[1] ?? 1;
  let parameter: number;
  if (s < 0) {
    if (!shading.extend[0]) return backgroundSample(shading, allowBackground, out);
    parameter = t0;
  } else if (s > 1) {
    if (!shading.extend[1]) return backgroundSample(shading, allowBackground, out);
    parameter = t1;
  } else {
    parameter = t0 + (t1 - t0) * s;
  }
  shading.inputs[0] = parameter;
  return evaluateColor(shading, out);
}

function evaluateColor(shading: Shading, out: Float64Array): boolean {
  if (shading.colorSpace.kind === 'none') return clearSample(out);
  shading.function.evaluate(shading.inputs, shading.outputs, 0);
  const rgb = shading.rgb;
  writeRgb(shading.colorSpace, shading.outputs, rgb);
  out[0] = toChannel(rgb[0] ?? 0) / CHANNEL_MAX;
  out[1] = toChannel(rgb[1] ?? 0) / CHANNEL_MAX;
  out[2] = toChannel(rgb[2] ?? 0) / CHANNEL_MAX;
  out[3] = 1;
  return true;
}

function backgroundSample(shading: Shading, allowBackground: boolean, out: Float64Array): boolean {
  if (!allowBackground || shading.background === undefined || shading.colorSpace.kind === 'none') {
    return clearSample(out);
  }
  out[0] = shading.background.red / CHANNEL_MAX;
  out[1] = shading.background.green / CHANNEL_MAX;
  out[2] = shading.background.blue / CHANNEL_MAX;
  out[3] = 1;
  return true;
}

function clearSample(out: Float64Array): boolean {
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  return false;
}

function readBackground(
  document: CosDocument,
  dictionary: PdfDictionary,
  colorSpace: ColorSpace,
  componentCount: number,
): Color | undefined {
  const entry = dictionary.entries.get('Background');
  if (entry === undefined) return undefined;
  const numbers = readFixedNumbers(document, entry, componentCount, '/Background del sombreado');
  return colorFromComponents(colorSpace, Float64Array.from(numbers));
}

function readBBox(document: CosDocument, dictionary: PdfDictionary): FormBBox | undefined {
  const entry = dictionary.entries.get('BBox');
  if (entry === undefined) return undefined;
  const numbers = readFixedNumbers(document, entry, 4, '/BBox del sombreado');
  const [x1, y1, x2, y2] = numbers;
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined)
    return undefined;
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const bottom = Math.min(y1, y2);
  const top = Math.max(y1, y2);
  if (!(right > left) || !(top > bottom)) {
    throw new PdfError('/BBox del sombreado no tiene área');
  }
  return { left, bottom, right, top };
}

function readDomain4(document: CosDocument, dictionary: PdfDictionary): Float64Array {
  const entry = dictionary.entries.get('Domain');
  if (entry === undefined) return Float64Array.of(0, 1, 0, 1);
  const numbers = readFixedNumbers(document, entry, 4, '/Domain del sombreado');
  if ((numbers[0] ?? 0) >= (numbers[1] ?? 0) || (numbers[2] ?? 0) >= (numbers[3] ?? 0)) {
    throw new PdfError('/Domain del sombreado type 1 no es válido');
  }
  return Float64Array.from(numbers);
}

function readDomain2(document: CosDocument, dictionary: PdfDictionary): Float64Array {
  const entry = dictionary.entries.get('Domain');
  if (entry === undefined) return Float64Array.of(0, 1);
  const numbers = readFixedNumbers(document, entry, 2, '/Domain del sombreado');
  if ((numbers[0] ?? 0) >= (numbers[1] ?? 0)) {
    throw new PdfError('/Domain del sombreado no es válido');
  }
  return Float64Array.from(numbers);
}

function readCoords(document: CosDocument, dictionary: PdfDictionary, count: number): Float64Array {
  const entry = dictionary.entries.get('Coords');
  if (entry === undefined) throw new PdfError('El sombreado no tiene /Coords');
  const numbers = readFixedNumbers(document, entry, count, '/Coords del sombreado');
  return Float64Array.from(numbers);
}

function readExtend(document: CosDocument, dictionary: PdfDictionary): readonly [boolean, boolean] {
  const entry = dictionary.entries.get('Extend');
  if (entry === undefined) return [false, false];
  const value = document.resolve(entry);
  if (
    value === null ||
    typeof value !== 'object' ||
    value.kind !== 'array' ||
    value.items.length !== 2
  ) {
    throw new PdfError('/Extend del sombreado no es un array de dos booleanos');
  }
  const first = document.resolve(value.items[0] ?? null);
  const second = document.resolve(value.items[1] ?? null);
  if (typeof first !== 'boolean' || typeof second !== 'boolean') {
    throw new PdfError('/Extend del sombreado no es un array de dos booleanos');
  }
  return [first, second];
}

function readMatrix(document: CosDocument, dictionary: PdfDictionary, key: string): Matrix {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return IDENTITY;
  const numbers = readFixedNumbers(document, entry, 6, `/${key} del sombreado`);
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
  object: PdfObject,
  expected: number,
  what: string,
): number[] {
  const value = document.resolve(object);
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
