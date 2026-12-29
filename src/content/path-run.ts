import { isWhitespace } from '../cos/lexer.ts';
import {
  addRectangle,
  closeSubpath,
  cubicTo,
  lineTo,
  moveTo,
  type PathState,
} from './path-builder.ts';

const MAX_RUN_OPERATORS = 4096;
const MAX_NUMBER_LENGTH = 64;
const MAX_RUN_OPERANDS = 6;
const DECIMAL_BASE = 10;
const PLUS = 0x2b;
const NO_POINT = -1;
const MAX_SMALL = 1e8;
const MINUS = 0x2d;
const DOT = 0x2e;
const ZERO = 0x30;
const NINE = 0x39;
const LOWER_C = 0x63;
const LOWER_E = 0x65;
const LOWER_F = 0x66;
const LOWER_H = 0x68;
const LOWER_L = 0x6c;
const LOWER_M = 0x6d;
const LOWER_R = 0x72;
const UPPER_S = 0x53;

export type PathSink = {
  readonly path: PathState;
  readonly paint: (operator: 'S' | 'f') => void;
};

export type PathRun = {
  end: number;
  operators: number;
};

const OTHER = 0;
const SEPARATOR = 1;
const NUMBER_START = 2;
const BYTE_KINDS = Uint8Array.from({ length: 256 }, (_, byte) => {
  if (isWhitespace(byte)) return SEPARATOR;
  return isNumberStart(byte) ? NUMBER_START : OTHER;
});
const POWERS = Float64Array.from(
  { length: MAX_NUMBER_LENGTH },
  (_, index) => DECIMAL_BASE ** index,
);

const numbers = new Float64Array(MAX_RUN_OPERANDS);
let numberEnd = 0;

export function readPathRun(
  bytes: Uint8Array,
  start: number,
  sink: PathSink,
  maxOperators: number,
  run: PathRun,
): void {
  const limit = Math.min(maxOperators, MAX_RUN_OPERATORS);
  const { length } = bytes;
  let position = start;
  let count = 0;
  let operators = 0;
  run.end = start;
  run.operators = 0;
  while (operators < limit && position < length) {
    const byte = bytes[position] ?? 0;
    const kind = BYTE_KINDS[byte] ?? OTHER;
    if (kind === SEPARATOR) {
      position += 1;
      continue;
    }
    if (kind === NUMBER_START) {
      if (count === MAX_RUN_OPERANDS) return;
      const value = scanNumber(bytes, position);
      if (Number.isNaN(value)) return;
      numbers[count] = value;
      count += 1;
      position = numberEnd;
      continue;
    }
    const end = position + (byte === LOWER_R ? 2 : 1);
    if (end >= length || BYTE_KINDS[bytes[end] ?? 0] !== SEPARATOR) return;
    if (!applyOperator(sink, byte, bytes[position + 1] ?? 0, count)) return;
    position = end;
    count = 0;
    operators += 1;
    run.end = end;
    run.operators = operators;
  }
}

function applyOperator(sink: PathSink, first: number, second: number, count: number): boolean {
  const { path } = sink;
  switch (first) {
    case LOWER_M:
      if (count !== 2) return false;
      moveTo(path, numbers[0] ?? 0, numbers[1] ?? 0);
      return true;
    case LOWER_L:
      if (count !== 2) return false;
      lineTo(path, numbers[0] ?? 0, numbers[1] ?? 0);
      return true;
    case LOWER_C:
      if (count !== 6) return false;
      cubicTo(
        path,
        numbers[0] ?? 0,
        numbers[1] ?? 0,
        numbers[2] ?? 0,
        numbers[3] ?? 0,
        numbers[4] ?? 0,
        numbers[5] ?? 0,
      );
      return true;
    case LOWER_R:
      if (count !== 4 || second !== LOWER_E) return false;
      addRectangle(path, numbers[0] ?? 0, numbers[1] ?? 0, numbers[2] ?? 0, numbers[3] ?? 0);
      return true;
    case LOWER_H:
      if (count !== 0) return false;
      closeSubpath(path);
      return true;
    case UPPER_S:
      if (count !== 0) return false;
      sink.paint('S');
      return true;
    case LOWER_F:
      if (count !== 0) return false;
      sink.paint('f');
      return true;
    default:
      return false;
  }
}

function scanNumber(bytes: Uint8Array, start: number): number {
  const { length } = bytes;
  let position = start;
  let byte = bytes[position] ?? 0;
  const negative = byte === MINUS;
  if (negative || byte === PLUS) position += 1;
  const first = position;
  let point = NO_POINT;
  let small = 0;
  let significand = 0;
  for (; position < length; position += 1) {
    byte = bytes[position] ?? 0;
    const digit = byte - ZERO;
    if (digit >= 0 && digit < DECIMAL_BASE) {
      if (small < MAX_SMALL) {
        small = small * DECIMAL_BASE + digit;
        significand = small;
      } else {
        significand = significand * DECIMAL_BASE + digit;
      }
    } else if (byte === DOT && point === NO_POINT) {
      point = position;
    } else {
      break;
    }
  }
  const digits = position - first - (point === NO_POINT ? 0 : 1);
  if (digits === 0 || position - start >= MAX_NUMBER_LENGTH) return Number.NaN;
  if (position >= length || BYTE_KINDS[byte] !== SEPARATOR) return Number.NaN;
  numberEnd = position;
  const fraction = point === NO_POINT ? 0 : position - point - 1;
  const size = fraction === 0 ? significand : significand / (POWERS[fraction] ?? 1);
  return negative && size !== 0 ? -size : size;
}

function isNumberStart(byte: number): boolean {
  return (byte >= ZERO && byte <= NINE) || byte === MINUS || byte === DOT || byte === PLUS;
}
