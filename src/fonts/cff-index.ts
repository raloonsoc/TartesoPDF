import { FontError } from './font-error.ts';

export type CffIndex = {
  readonly entries: readonly Uint8Array[];
  readonly next: number;
};

export type CffDict = ReadonlyMap<number, readonly number[]>;

const INDEX_COUNT_SIZE = 2;
const INDEX_OFF_SIZE = 1;
const MAX_OFF_SIZE = 4;
const DICT_OPERAND_LIMIT = 48;
const SHORT_INT = 28;
const LONG_INT = 29;
const REAL = 30;
const FIXED = 255;
const ESCAPE = 12;
const ESCAPED_OPERATOR_BASE = 1200;
const FIXED_DIVISOR = 65536;
const REAL_NIBBLE_END = 0xf;
const REAL_NIBBLE_DECIMAL = 0xa;
const REAL_NIBBLE_EXPONENT = 0xb;
const REAL_NIBBLE_EXPONENT_NEGATIVE = 0xc;
const REAL_NIBBLE_MINUS = 0xe;
const MAX_REAL_TEXT_LENGTH = 64;
const MAX_BROKEN_OPERANDS = 64;
const MAX_DAMAGE_NOTES = 16;

export function readU16(data: Uint8Array, offset: number): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 2 > data.length) {
    throw new FontError(`Lectura de 16 bits fuera de los límites en el desplazamiento ${offset}`);
  }
  const high = data[offset] ?? 0;
  const low = data[offset + 1] ?? 0;
  return high * 0x100 + low;
}

export function readI32(data: Uint8Array, offset: number): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 4 > data.length) {
    throw new FontError(`Lectura de 32 bits fuera de los límites en el desplazamiento ${offset}`);
  }
  const b0 = data[offset] ?? 0;
  const b1 = data[offset + 1] ?? 0;
  const b2 = data[offset + 2] ?? 0;
  const b3 = data[offset + 3] ?? 0;
  return (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
}

function readOffset(data: Uint8Array, offset: number, size: number): number {
  let value = 0;
  for (let index = 0; index < size; index++) {
    value = value * 256 + (data[offset + index] ?? 0);
  }
  return value;
}

function noteDamage(damage: string[] | undefined, note: string): void {
  if (damage !== undefined && damage.length < MAX_DAMAGE_NOTES) damage.push(note);
}

export function parseIndex(
  data: Uint8Array,
  start: number,
  damage?: string[],
  nonEmpty = false,
): CffIndex {
  if (!Number.isInteger(start) || start < 0 || start + INDEX_COUNT_SIZE > data.length) {
    throw new FontError(`Índice CFF fuera de los límites en el desplazamiento ${start}`);
  }
  const count = readU16(data, start);
  if (count === 0) return { entries: [], next: start + INDEX_COUNT_SIZE };
  const offSizePosition = start + INDEX_COUNT_SIZE;
  if (offSizePosition >= data.length) {
    throw new FontError('Índice CFF truncado sin tamaño de desplazamiento');
  }
  const offSize = data[offSizePosition] ?? 0;
  if (offSize < 1 || offSize > MAX_OFF_SIZE) {
    throw new FontError(`Tamaño de desplazamiento CFF no admitido: ${offSize}`);
  }
  const offsetsStart = offSizePosition + INDEX_OFF_SIZE;
  const offsetsLength = (count + 1) * offSize;
  if (offsetsStart + offsetsLength > data.length) {
    throw new FontError(
      `El índice CFF declara ${count} entradas y sus desplazamientos no caben en el fichero`,
    );
  }
  const dataStart = offsetsStart + offsetsLength;
  const base = dataStart - 1;
  const limit = data.length - base;
  const offsets = new Uint32Array(count + 1);
  for (let index = 0; index <= count; index++) {
    offsets[index] = readOffset(data, offsetsStart + index * offSize, offSize);
  }
  offsets[0] = 1;
  const declaredEnd = offsets[count] ?? 0;
  const { doubtful, highest } = checkOffsets(offsets, limit);
  const entries: Uint8Array[] = [];
  let previousEmpty = false;
  let lost = 0;
  for (let index = 0; index < count; index++) {
    const begin = offsets[index] ?? 0;
    const end = offsets[index + 1] ?? 0;
    const unreliable = doubtful[index] === 1 || doubtful[index + 1] === 1;
    if (unreliable || previousEmpty) {
      entries.push(data.subarray(dataStart, dataStart));
      lost++;
    } else {
      entries.push(data.subarray(base + begin, base + end));
    }
    previousEmpty = nonEmpty && !unreliable && begin === end;
  }
  if (lost > 0) noteDamage(damage, `${lost} entradas perdidas en un INDEX`);
  const usableEnd = declaredEnd >= 1 && declaredEnd <= limit ? declaredEnd : highest;
  return { entries, next: base + Math.max(usableEnd, highest) };
}

function checkOffsets(
  offsets: Uint32Array,
  limit: number,
): { doubtful: Uint8Array; highest: number } {
  const doubtful = new Uint8Array(offsets.length);
  let highest = 1;
  for (let index = 0; index < offsets.length; index++) {
    const offset = offsets[index] ?? 0;
    if (offset < highest || offset > limit) {
      doubtful[index] = 1;
      continue;
    }
    const next = offsets[index + 1];
    if (next !== undefined && next >= 1 && next <= limit && offset > next) {
      doubtful[index] = 1;
      doubtful[index + 1] = 1;
    }
    if (doubtful[index] !== 1) highest = offset;
  }
  return { doubtful, highest };
}

function readReal(data: Uint8Array, start: number): { value: number; next: number } {
  let text = '';
  let position = start;
  let terminated = false;
  while (position < data.length) {
    const byte = data[position] ?? 0;
    position++;
    for (let nibbleIndex = 0; nibbleIndex < 2; nibbleIndex++) {
      const nibble = nibbleIndex === 0 ? byte >> 4 : byte & 0x0f;
      if (nibble === REAL_NIBBLE_END) {
        terminated = true;
        break;
      }
      let piece: string;
      if (nibble <= 9) {
        piece = String(nibble);
      } else if (nibble === REAL_NIBBLE_DECIMAL) {
        piece = '.';
      } else if (nibble === REAL_NIBBLE_EXPONENT) {
        piece = 'E';
      } else if (nibble === REAL_NIBBLE_EXPONENT_NEGATIVE) {
        piece = 'E-';
      } else if (nibble === REAL_NIBBLE_MINUS) {
        piece = '-';
      } else {
        throw new FontError(`Número real CFF con nibble reservado: ${nibble}`);
      }
      if (text.length + piece.length > MAX_REAL_TEXT_LENGTH) {
        throw new FontError(
          `Número real CFF demasiado largo: supera ${MAX_REAL_TEXT_LENGTH} caracteres`,
        );
      }
      text += piece;
    }
    if (terminated) break;
  }
  if (!terminated) throw new FontError('Número real CFF truncado');
  const value = Number(text);
  if (text.length === 0 || !Number.isFinite(value)) {
    throw new FontError(`Número real CFF inválido: "${text}"`);
  }
  return { value, next: position };
}

function readNumber(
  data: Uint8Array,
  position: number,
): { value: number; next: number } | undefined {
  const b0 = data[position];
  if (b0 === undefined) throw new FontError('Dict CFF truncado al leer un operando');
  if (b0 >= 32 && b0 <= 246) return { value: b0 - 139, next: position + 1 };
  if (b0 >= 247 && b0 <= 250) {
    const b1 = data[position + 1];
    if (b1 === undefined) throw new FontError('Dict CFF truncado al leer un entero corto');
    return { value: (b0 - 247) * 256 + b1 + 108, next: position + 2 };
  }
  if (b0 >= 251 && b0 <= 254) {
    const b1 = data[position + 1];
    if (b1 === undefined) throw new FontError('Dict CFF truncado al leer un entero corto');
    return { value: -(b0 - 251) * 256 - b1 - 108, next: position + 2 };
  }
  if (b0 === SHORT_INT) {
    if (position + 3 > data.length) throw new FontError('Dict CFF truncado al leer un entero');
    const high = data[position + 1] ?? 0;
    const low = data[position + 2] ?? 0;
    const raw = (high << 8) | low;
    return { value: raw >= 0x8000 ? raw - 0x10000 : raw, next: position + 3 };
  }
  if (b0 === LONG_INT) {
    return { value: readI32(data, position + 1), next: position + 5 };
  }
  if (b0 === REAL) return readReal(data, position + 1);
  if (b0 === FIXED) {
    const raw = readI32(data, position + 1);
    return { value: raw / FIXED_DIVISOR, next: position + 5 };
  }
  return undefined;
}

function skipReal(data: Uint8Array, start: number): number {
  for (let position = start; position < data.length; position++) {
    const byte = data[position] ?? 0;
    if (byte >> 4 === REAL_NIBBLE_END || (byte & 0x0f) === REAL_NIBBLE_END) return position + 1;
  }
  return data.length;
}

function readOperand(
  data: Uint8Array,
  position: number,
): { value: number; next: number } | { value: undefined; next: number; problem: string } {
  const byte = data[position] ?? 0;
  try {
    const number = readNumber(data, position);
    if (number !== undefined) return number;
    return { value: undefined, next: position + 1, problem: `Byte reservado en Dict CFF: ${byte}` };
  } catch (error) {
    if (!(error instanceof FontError)) throw error;
    const next = byte === REAL ? skipReal(data, position + 1) : data.length;
    return { value: undefined, next, problem: error.message };
  }
}

export function parseDict(data: Uint8Array, damage?: string[]): CffDict {
  const result = new Map<number, readonly number[]>();
  const operands: number[] = [];
  let problem: string | undefined;
  let position = 0;
  let broken = 0;
  while (position < data.length && broken < MAX_BROKEN_OPERANDS) {
    const byte = data[position] ?? 0;
    if (byte <= 21) {
      position++;
      let key = byte;
      if (byte === ESCAPE) {
        const second = data[position];
        if (second === undefined) {
          problem = 'Operador escapado del Dict CFF truncado';
          break;
        }
        position++;
        key = ESCAPED_OPERATOR_BASE + second;
      }
      result.set(key, problem === undefined ? operands.slice() : []);
      if (problem !== undefined) noteDamage(damage, problem);
      operands.length = 0;
      problem = undefined;
      continue;
    }
    const operand = readOperand(data, position);
    position = operand.next;
    if (operand.value === undefined) {
      broken++;
      problem ??= operand.problem;
    } else if (operands.length < DICT_OPERAND_LIMIT) operands.push(operand.value);
    else problem ??= 'Demasiados operandos en una entrada del Dict CFF';
  }
  if (problem !== undefined) noteDamage(damage, problem);
  else if (operands.length > 0) noteDamage(damage, 'Dict CFF con operandos sin operador al final');
  return result;
}

export function dictNumber(dict: CffDict, key: number): number | undefined {
  const operands = dict.get(key);
  if (operands === undefined || operands.length === 0) return undefined;
  return operands[operands.length - 1];
}

export function dictOperands(dict: CffDict, key: number): readonly number[] | undefined {
  return dict.get(key);
}

export function tolerate<Value>(damage: string[], read: () => Value, fallback: () => Value): Value {
  try {
    return read();
  } catch (error) {
    if (!(error instanceof FontError)) throw error;
    noteDamage(damage, error.message);
    return fallback();
  }
}

export function requireOffset(dict: CffDict, key: number, label: string): number {
  const value = dictNumber(dict, key);
  if (value === undefined || !Number.isInteger(value) || value < 0) {
    throw new FontError(`La fuente CFF no declara un ${label} válido`);
  }
  return value;
}

export function isDiscarded(dict: CffDict, key: number): boolean {
  return dict.get(key)?.length === 0;
}

export function requireReadable(dict: CffDict, key: number, label: string): void {
  if (isDiscarded(dict, key)) throw new FontError(`La entrada ${label} del Dict CFF está dañada`);
}
