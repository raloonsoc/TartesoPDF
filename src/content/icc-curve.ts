import { IccError } from './icc-error.ts';

const MAX_CURVE_ENTRIES = 1 << 16;
const CURVE_HEADER_BYTES = 12;
const TABLE_MAX = 65_535;
const GAMMA_ONE = 256;
const FIXED_ONE = 65_536;
const PARAMETERS_PER_TYPE: readonly number[] = [1, 3, 4, 5, 7];

export type Curve = (value: number) => number;

export type ProfileCurve = {
  readonly evaluate: Curve;
  readonly retainedBytes: number;
};

type ParsedCurve = {
  readonly raw: Curve;
  readonly threshold: number;
  readonly retainedBytes: number;
};

export function readProfileCurve(tag: DataView): ProfileCurve {
  const { raw, threshold, retainedBytes } = readCurve(tag);
  for (const end of [0, 1, Math.min(1, Math.max(0, threshold))]) {
    if (!Number.isFinite(raw(end))) throw new IccError('Una curva se desborda');
  }
  return { evaluate: (value) => Math.min(1, Math.max(0, raw(value))), retainedBytes };
}

function readCurve(tag: DataView): ParsedCurve {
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

function readTableCurve(tag: DataView): ParsedCurve {
  const count = tag.getUint32(8);
  if (count > MAX_CURVE_ENTRIES || CURVE_HEADER_BYTES + 2 * count > tag.byteLength) {
    throw new IccError(`Una curva declara demasiadas entradas: ${count}`);
  }
  if (count === 0) return plainCurve((value) => value);
  if (count === 1) {
    const gamma = tag.getUint16(CURVE_HEADER_BYTES) / GAMMA_ONE;
    if (gamma <= 0) throw new IccError('Una curva tiene gamma cero');
    return plainCurve((value) => value ** gamma);
  }
  const table = new Uint16Array(count);
  for (let index = 0; index < count; index++) {
    table[index] = tag.getUint16(CURVE_HEADER_BYTES + 2 * index);
  }
  return {
    raw: (value) => interpolate(table, value) / TABLE_MAX,
    threshold: 0,
    retainedBytes: table.byteLength,
  };
}

function plainCurve(raw: Curve, threshold = 0): ParsedCurve {
  return { raw, threshold, retainedBytes: 0 };
}

function interpolate(table: Uint16Array, value: number): number {
  const position = value * (table.length - 1);
  const low = Math.min(table.length - 2, Math.floor(position));
  const from = table[low] ?? 0;
  return from + ((table[low + 1] ?? 0) - from) * (position - low);
}

function readParametricCurve(tag: DataView): ParsedCurve {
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
      return plainCurve((value) => value ** gamma);
    case 1:
      return plainCurve((value) => (value >= -b / a ? power(value) : 0), -b / a);
    case 2:
      return plainCurve((value) => (value >= -b / a ? power(value) + c : c), -b / a);
    case 3:
      return plainCurve((value) => (value >= d ? power(value) : c * value), d);
    default:
      return plainCurve((value) => (value >= d ? power(value) + e : c * value + f), d);
  }
}
