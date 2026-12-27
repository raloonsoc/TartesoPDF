import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { CHANNEL_MAX, toChannel, writeRgb } from './color-space.ts';
import { IDENTITY, invert, type Matrix } from './matrix.ts';
import { compileFunction } from './pdf-function.ts';
import { backgroundSample, clearSample, outsideShadingBBox } from './shading-sample.ts';
import type { ParametricShading, ShadingHeader } from './shading.ts';
import { readFixedNumbers } from './shading-entries.ts';

export function resolveParametricShading(
  document: CosDocument,
  dictionary: PdfDictionary,
  shadingType: 1 | 2 | 3,
  header: ShadingHeader,
): ParametricShading {
  if (header.colorSpace.kind === 'indexed') {
    throw new PdfError('Espacio de color del sombreado no admitido: /Indexed con /Function');
  }
  const { colorSpace, background, bbox } = header;
  const componentCount = colorSpace.components;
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
      rgb: header.rgb,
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
      rgb: header.rgb,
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
    rgb: header.rgb,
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
  shading: ParametricShading,
  x: number,
  y: number,
  out: Float64Array,
  allowBackground: boolean,
): boolean {
  if (outsideShadingBBox(shading, x, y)) return clearSample(out);
  if (shading.kind === 'function') {
    return sampleFunctionShading(shading, x, y, out, allowBackground);
  }
  if (shading.kind === 'axial') {
    return sampleAxialShading(shading, x, y, out, allowBackground);
  }
  return sampleRadialShading(shading, x, y, out, allowBackground);
}

function sampleFunctionShading(
  shading: ParametricShading,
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
  shading: ParametricShading,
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
  shading: ParametricShading,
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

function evaluateColor(shading: ParametricShading, out: Float64Array): boolean {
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
