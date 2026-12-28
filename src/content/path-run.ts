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

const WHITESPACE = new Uint8Array(256);
for (let byte = 0; byte < WHITESPACE.length; byte += 1) {
  if (isWhitespace(byte)) WHITESPACE[byte] = 1;
}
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
  let position = start;
  let count = 0;
  run.end = start;
  run.operators = 0;
  while (run.operators < limit) {
    if (position >= bytes.length) return;
    const byte = bytes[position] ?? 0;
    if (WHITESPACE[byte] === 1) {
      position += 1;
      continue;
    }
    if (isNumberStart(byte)) {
      if (count === MAX_RUN_OPERANDS) return;
      const value = scanNumber(bytes, position);
      if (Number.isNaN(value)) return;
      numbers[count] = value;
      count += 1;
      position = numberEnd;
      continue;
    }
    const length = byte === LOWER_R ? 2 : 1;
    const end = position + length;
    if (!isSeparator(bytes[end])) return;
    if (!applyOperator(sink, byte, bytes[position + 1] ?? 0, count)) return;
    position = end;
    count = 0;
    run.end = end;
    run.operators += 1;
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
  let sign = 1;
  const first = bytes[position];
  if (first === PLUS) position += 1;
  else if (first === MINUS) {
    sign = -1;
    position += 1;
  }
  let digits = 0;
  let fraction = 0;
  let dotted = false;
  let significand = 0;
  while (position < length) {
    const byte = bytes[position] ?? 0;
    if (byte >= ZERO && byte <= NINE) {
      digits += 1;
      significand = significand * DECIMAL_BASE + (byte - ZERO);
      if (dotted) fraction += 1;
    } else if (byte === DOT && !dotted) {
      dotted = true;
    } else {
      break;
    }
    position += 1;
  }
  if (digits === 0 || position - start >= MAX_NUMBER_LENGTH) return Number.NaN;
  if (!isSeparator(bytes[position])) return Number.NaN;
  numberEnd = position;
  const value =
    fraction === 0 ? sign * significand : (sign * significand) / (POWERS[fraction] ?? 1);
  if (!Number.isFinite(value)) return Number.NaN;
  return value === 0 ? 0 : value;
}

function isSeparator(byte: number | undefined): boolean {
  return byte !== undefined && WHITESPACE[byte] === 1;
}

function isNumberStart(byte: number): boolean {
  return (byte >= ZERO && byte <= NINE) || byte === MINUS || byte === DOT || byte === PLUS;
}
