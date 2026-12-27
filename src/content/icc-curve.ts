import { IccError } from './icc-error.ts';

export const CURVE_SAMPLES = 2048;

const MAX_CURVE_ENTRIES = 1 << 16;
const CURVE_HEADER_BYTES = 12;
const TABLE_MAX = 65_535;
const GAMMA_ONE = 256;
const FIXED_ONE = 65_536;
const PARAMETERS_PER_TYPE: readonly number[] = [1, 3, 4, 5, 7];

type Curve = (value: number) => number;

export function writeCurveSamples(tag: DataView, out: Float32Array): void {
  const curve = readCurve(tag);
  for (let index = 0; index < out.length; index++) {
    const value = curve(index / (out.length - 1));
    if (Number.isNaN(value)) throw new IccError('Una curva no tiene valor en todo su recorrido');
    out[index] = Math.min(1, Math.max(0, value));
  }
}

function readCurve(tag: DataView): Curve {
  if (tag.byteLength < CURVE_HEADER_BYTES) throw new IccError('Una curva está cortada');
  const type = readSignature(tag, 0);
  if (type === 'curv') return readTableCurve(tag);
  if (type === 'para') return readParametricCurve(tag);
  throw new IccError('Una curva no es ni curv ni para');
}

export function readSignature(view: DataView, offset: number): string {
  return String.fromCharCode(
    view.getUint8(offset),
    view.getUint8(offset + 1),
    view.getUint8(offset + 2),
    view.getUint8(offset + 3),
  );
}

export function readFixed(view: DataView, offset: number): number {
  return view.getInt32(offset) / FIXED_ONE;
}

function readTableCurve(tag: DataView): Curve {
  const count = tag.getUint32(8);
  if (count > MAX_CURVE_ENTRIES || CURVE_HEADER_BYTES + 2 * count > tag.byteLength) {
    throw new IccError(`Una curva declara demasiadas entradas: ${count}`);
  }
  if (count === 0) return (value) => value;
  if (count === 1) {
    const gamma = tag.getUint16(CURVE_HEADER_BYTES) / GAMMA_ONE;
    if (gamma <= 0) throw new IccError('Una curva tiene gamma cero');
    return (value) => value ** gamma;
  }
  const table = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    table[index] = tag.getUint16(CURVE_HEADER_BYTES + 2 * index) / TABLE_MAX;
  }
  return (value) => interpolate(table, 0, count, value);
}

export function interpolate(
  table: Float64Array | Float32Array,
  start: number,
  count: number,
  value: number,
): number {
  const position = value * (count - 1);
  const low = Math.min(count - 2, Math.floor(position));
  const from = table[start + low] ?? 0;
  return from + ((table[start + low + 1] ?? 0) - from) * (position - low);
}

function readParametricCurve(tag: DataView): Curve {
  const type = tag.getUint16(8);
  const count = PARAMETERS_PER_TYPE[type];
  if (count === undefined) throw new IccError(`Tipo de curva paramétrica desconocido: ${type}`);
  if (CURVE_HEADER_BYTES + 4 * count > tag.byteLength) {
    throw new IccError('Una curva paramétrica está cortada');
  }
  const [gamma = 0, a = 1, b = 0, c = 0, d = 0, e = 0, f = 0] = Array.from(
    { length: count },
    (_, index) => readFixed(tag, CURVE_HEADER_BYTES + 4 * index),
  );
  if (gamma <= 0) throw new IccError('Una curva paramétrica tiene un exponente no positivo');
  if ((type === 1 || type === 2) && a <= 0) {
    throw new IccError('Una curva paramétrica tiene una pendiente no positiva');
  }
  const power = (value: number) => Math.max(0, a * value + b) ** gamma;
  switch (type) {
    case 0:
      return (value) => value ** gamma;
    case 1:
      return (value) => (value >= -b / a ? power(value) : 0);
    case 2:
      return (value) => (value >= -b / a ? power(value) + c : c);
    case 3:
      return (value) => (value >= d ? power(value) : c * value);
    default:
      return (value) => (value >= d ? power(value) + e : c * value + f);
  }
}
