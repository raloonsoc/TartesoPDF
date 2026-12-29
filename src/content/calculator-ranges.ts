import type { Graph, Kind, Range } from './calculator-graph.ts';
import { FULL_TURN, MAX_INTEGER, MIN_INTEGER } from './calculator-machine.ts';
import { Opcode } from './calculator-program.ts';

const SAFE_MAGNITUDE = 1e300;
const SINE_UNDERFLOW_MAGNITUDE = 1e-300;
const BOOLEAN_KIND: Kind = 1;

type Bounds = {
  readonly low: number;
  readonly high: number;
  readonly integer: boolean;
  readonly negativeZero: boolean;
};

export function rangeOf(
  graph: Graph,
  operation: Opcode,
  left: number,
  right: number,
  kind: Kind,
): Range {
  if (kind === BOOLEAN_KIND) return exact(0, 1);
  const first = boundsOf(graph, left);
  const second = right < 0 ? first : boundsOf(graph, right);
  switch (operation) {
    case Opcode.add:
      return checked(
        first.low + second.low,
        first.high + second.high,
        first.integer && second.integer,
        first.negativeZero && second.negativeZero,
      );
    case Opcode.sub:
      return checked(
        first.low - second.high,
        first.high - second.low,
        first.integer && second.integer,
        first.negativeZero && containsZero(second),
      );
    case Opcode.mul:
      return left === right ? squared(first) : multiplied(first, second);
    case Opcode.neg:
      return finite(-first.high, -first.low, first.integer, containsZero(first));
    case Opcode.abs: {
      const low = containsZero(first) ? 0 : Math.min(Math.abs(first.low), Math.abs(first.high));
      return finite(low, Math.max(Math.abs(first.low), Math.abs(first.high)), first.integer, false);
    }
    case Opcode.cvr:
      return finite(first.low, first.high, first.integer, first.negativeZero);
    case Opcode.floor:
      return finite(Math.floor(first.low), Math.floor(first.high), true, first.negativeZero);
    case Opcode.round:
      return finite(
        Math.floor(first.low + 0.5),
        Math.floor(first.high + 0.5),
        true,
        first.negativeZero || (first.low < 0 && first.high > -1),
      );
    case Opcode.ceiling:
      return finite(Math.ceil(first.low), Math.ceil(first.high), true, truncatesToZero(first));
    case Opcode.truncate:
      return finite(Math.trunc(first.low), Math.trunc(first.high), true, truncatesToZero(first));
    case Opcode.cvi:
      return finite(int32(first.low), int32(first.high), true, truncatesToZero(first));
    case Opcode.sqrt:
      return squareRoot(first);
    case Opcode.sin:
      return finite(-1, 1, false, sineReachesNegativeZero(first));
    case Opcode.cos:
      return finite(-1, 1, false, false);
    case Opcode.atan:
      return finite(0, FULL_TURN, false, first.negativeZero || first.low < 0);
    case Opcode.div:
    case Opcode.exp:
    case Opcode.ln:
    case Opcode.log:
      return unknown(false, true);
    case Opcode.idiv: {
      const magnitude = Math.max(Math.abs(int32(first.low)), Math.abs(int32(first.high)));
      const negative = first.negativeZero || first.low < 0 || second.low < 0;
      return finite(int32(-magnitude), int32(magnitude), true, negative);
    }
    case Opcode.mod:
      return remainder(first, second);
    case Opcode.and:
      if (isNatural(first) && isNatural(second)) return exact(0, Math.min(first.high, second.high));
      if (isNatural(first)) return exact(0, first.high);
      if (isNatural(second)) return exact(0, second.high);
      return exact(MIN_INTEGER, MAX_INTEGER);
    case Opcode.or:
    case Opcode.xor:
      if (!isNatural(first) || !isNatural(second)) return exact(MIN_INTEGER, MAX_INTEGER);
      return exact(0, 2 ** Math.ceil(Math.log2(Math.max(first.high, second.high) + 1)) - 1);
    case Opcode.not:
      if (isNatural(first)) return exact(-first.high - 1, -first.low - 1);
      return exact(MIN_INTEGER, MAX_INTEGER);
    case Opcode.bitshift:
      return exact(MIN_INTEGER, MAX_INTEGER);
    default:
      return unknown(false, true);
  }
}

function boundsOf(graph: Graph, id: number): Bounds {
  return {
    low: graph.low[id] ?? 0,
    high: graph.high[id] ?? 0,
    integer: graph.integers[id] === true,
    negativeZero: graph.negativeZeros[id] === true,
  };
}

function exact(low: number, high: number): Range {
  return { low, high, integer: true, negativeZero: false, unchecked: false };
}

function finite(low: number, high: number, integer: boolean, negativeZero: boolean): Range {
  return { low, high, integer, negativeZero, unchecked: false };
}

function unknown(integer: boolean, negativeZero: boolean): Range {
  return {
    low: Number.NEGATIVE_INFINITY,
    high: Number.POSITIVE_INFINITY,
    integer,
    negativeZero,
    unchecked: true,
  };
}

function checked(low: number, high: number, integer: boolean, negativeZero: boolean): Range {
  if (low >= -SAFE_MAGNITUDE && high <= SAFE_MAGNITUDE) {
    return finite(low, high, integer, negativeZero);
  }
  return {
    ...unknown(integer, negativeZero),
    low: low >= 0 ? 0 : Number.NEGATIVE_INFINITY,
    high: high <= 0 ? 0 : Number.POSITIVE_INFINITY,
  };
}

function squared(bounds: Bounds): Range {
  const least = containsZero(bounds) ? 0 : Math.min(bounds.low ** 2, bounds.high ** 2);
  return checked(least, Math.max(bounds.low ** 2, bounds.high ** 2), bounds.integer, false);
}

function multiplied(first: Bounds, second: Bounds): Range {
  const corners = [
    product(first.low, second.low),
    product(first.low, second.high),
    product(first.high, second.low),
    product(first.high, second.high),
  ];
  const exactFactors = first.integer && second.integer;
  const negativeZero =
    first.negativeZero ||
    second.negativeZero ||
    (first.low < 0 && (!exactFactors || containsZero(second))) ||
    (second.low < 0 && (!exactFactors || containsZero(first)));
  return checked(
    Math.min(...corners),
    Math.max(...corners),
    first.integer && second.integer,
    negativeZero,
  );
}

function product(first: number, second: number): number {
  return first === 0 || second === 0 ? 0 : first * second;
}

function squareRoot(bounds: Bounds): Range {
  const low = bounds.low > 0 ? Math.sqrt(bounds.low) : 0;
  const high = bounds.high > 0 ? Math.sqrt(bounds.high) : 0;
  const range = finite(low, high, false, bounds.negativeZero);
  return bounds.low < 0 ? { ...range, unchecked: true } : range;
}

function remainder(first: Bounds, second: Bounds): Range {
  const divisor = Math.max(Math.abs(int32(second.low)), Math.abs(int32(second.high)));
  const dividend = Math.max(Math.abs(int32(first.low)), Math.abs(int32(first.high)));
  const magnitude = Math.min(dividend, Math.max(divisor - 1, 0));
  const negative = first.low < 0 || first.negativeZero;
  return finite(first.low < 0 ? -magnitude : 0, first.high > 0 ? magnitude : 0, true, negative);
}

function int32(value: number): number {
  return Math.trunc(Math.min(Math.max(value, MIN_INTEGER), MAX_INTEGER));
}

function containsZero(bounds: Bounds): boolean {
  return bounds.low <= 0 && bounds.high >= 0;
}

function truncatesToZero(bounds: Bounds): boolean {
  return bounds.negativeZero || (bounds.low < 0 && bounds.high > -1);
}

function sineReachesNegativeZero(bounds: Bounds): boolean {
  return bounds.negativeZero || (bounds.low < 0 && bounds.high > -SINE_UNDERFLOW_MAGNITUDE);
}

function isNatural(bounds: Bounds): boolean {
  return bounds.integer && bounds.low >= 0 && bounds.high <= MAX_INTEGER;
}
