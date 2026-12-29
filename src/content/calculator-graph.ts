import { Machine, MAX_INTEGER, MIN_INTEGER, Tag } from './calculator-machine.ts';
import { Opcode } from './calculator-program.ts';
import { rangeOf } from './calculator-ranges.ts';

export const Node = {
  constant: 100,
  input: 101,
  phi: 102,
  branch: 103,
} as const;

export type Operation = Opcode | (typeof Node)[keyof typeof Node];

export enum Kind {
  number,
  boolean,
  mixed,
}

const MAX_NODES = 1 << 20;
const OPERATION_STRIDE = 2 ** 42;
const OPERAND_STRIDE = 2 ** 21;
export const NONE = -1;

export type Branch = {
  readonly condition: number;
  readonly taken: number[];
  readonly skipped: number[];
  readonly phis: number[];
};

export class UncompilableError extends Error {
  override readonly name = 'UncompilableError';
}

export type Range = {
  readonly low: number;
  readonly high: number;
  readonly integer: boolean;
  readonly negativeZero: boolean;
  readonly unchecked: boolean;
};

export class Graph {
  readonly operations: Operation[] = [];
  readonly left: number[] = [];
  readonly right: number[] = [];
  readonly kinds: Kind[] = [];
  readonly low: number[] = [];
  readonly high: number[] = [];
  readonly integers: boolean[] = [];
  readonly negativeZeros: boolean[] = [];
  readonly unchecked: boolean[] = [];
  readonly branches = new Map<number, Branch>();
  region: number[] = [];
  private readonly regionOf: number[] = [];
  private readonly openRegions: boolean[] = [true];
  private currentRegion = 0;
  private readonly known = new Map<number, number>();
  private readonly constants = new Map<number, number>();
  private readonly booleans: [number, number] = [NONE, NONE];
  private negativeZeroConstant = NONE;
  private readonly machine = new Machine();

  get size(): number {
    return this.operations.length;
  }

  constant(value: number, kind: Kind = Kind.number): number {
    const safe = Number.isFinite(value) ? value : 0;
    if (kind === Kind.boolean) {
      const index = safe === 0 ? 0 : 1;
      if (this.booleans[index] === NONE) this.booleans[index] = this.leaf(index, kind);
      return this.booleans[index];
    }
    if (Object.is(safe, -0)) {
      if (this.negativeZeroConstant === NONE) this.negativeZeroConstant = this.leaf(safe, kind);
      return this.negativeZeroConstant;
    }
    let id = this.constants.get(safe);
    if (id === undefined) {
      id = this.leaf(safe, kind);
      this.constants.set(safe, id);
    }
    return id;
  }

  private leaf(value: number, kind: Kind): number {
    return this.add(Node.constant, NONE, NONE, kind, {
      low: value,
      high: value,
      integer: Number.isInteger(value),
      negativeZero: Object.is(value, -0),
      unchecked: false,
    });
  }

  input(index: number, low: number, high: number): number {
    return this.add(Node.input, index, NONE, Kind.number, {
      low,
      high,
      integer: false,
      negativeZero: low <= 0 && high >= 0,
      unchecked: false,
    });
  }

  constantValue(id: number): number | undefined {
    return this.operations[id] === Node.constant ? this.low[id] : undefined;
  }

  fitsInt32(id: number): boolean {
    return (
      this.integers[id] === true &&
      this.negativeZeros[id] !== true &&
      (this.low[id] ?? 0) >= MIN_INTEGER &&
      (this.high[id] ?? 0) <= MAX_INTEGER
    );
  }

  unary(operation: Opcode, operand: number): number {
    const kind = this.kindOf(operand);
    if (operation === Opcode.not && kind === Kind.mixed) {
      throw new UncompilableError('«not» sobre un valor de tipo no demostrable');
    }
    const value = this.constantValue(operand);
    if (value !== undefined) return this.fold(operation, value, kind);
    const simpler = this.simplifyUnary(operation, operand, kind);
    if (simpler !== undefined) return simpler;
    const result = operation === Opcode.not ? kind : Kind.number;
    return this.share(operation, operand, NONE, result);
  }

  binary(operation: Opcode, first: number, second: number): number {
    let left = first;
    let right = second;
    let code = operation;
    const leftKind = this.kindOf(left);
    const rightKind = this.kindOf(right);
    const equality = code === Opcode.eq || code === Opcode.ne;
    if (equality) {
      if (leftKind === Kind.mixed || rightKind === Kind.mixed) {
        throw new UncompilableError('comparación de un valor de tipo no demostrable');
      }
      if (leftKind !== rightKind) return this.constant(code === Opcode.ne ? 1 : 0, Kind.boolean);
    }
    const leftValue = this.constantValue(left);
    const rightValue = this.constantValue(right);
    if (leftValue !== undefined && rightValue !== undefined) {
      return this.fold(code, leftValue, leftKind, rightValue, rightKind);
    }
    if (code === Opcode.sub && rightValue !== undefined && rightKind === Kind.number) {
      code = Opcode.add;
      right = this.constant(-rightValue);
    }
    if (code === Opcode.gt || code === Opcode.ge) {
      code = code === Opcode.gt ? Opcode.lt : Opcode.le;
      [left, right] = [right, left];
    }
    const simpler = this.simplifyBinary(code, left, right);
    if (simpler !== undefined) return simpler;
    if (isCommutative(code) && left > right) [left, right] = [right, left];
    return this.share(code, left, right, resultKind(code, leftKind, rightKind));
  }

  phi(branch: number, then: number, otherwise: number): number {
    const thenKind = this.kindOf(then);
    const kind = thenKind === this.kindOf(otherwise) ? thenKind : Kind.mixed;
    const low = Math.min(this.low[then] ?? 0, this.low[otherwise] ?? 0);
    const high = Math.max(this.high[then] ?? 0, this.high[otherwise] ?? 0);
    const id = this.add(Node.phi, then, otherwise, kind, {
      low,
      high,
      integer: this.integers[then] === true && this.integers[otherwise] === true,
      negativeZero: this.negativeZeros[then] === true || this.negativeZeros[otherwise] === true,
      unchecked: false,
    });
    this.branches.get(branch)?.phis.push(id);
    return id;
  }

  branch(condition: number): { readonly id: number; readonly branch: Branch } {
    const branch: Branch = { condition, taken: [], skipped: [], phis: [] };
    const id = this.add(Node.branch, condition, NONE, Kind.number, {
      low: 0,
      high: 0,
      integer: false,
      negativeZero: false,
      unchecked: false,
    });
    this.region.push(id);
    this.branches.set(id, branch);
    return { id, branch };
  }

  within(statements: number[], build: () => void): void {
    const outer = this.region;
    const outerRegion = this.currentRegion;
    this.region = statements;
    this.currentRegion = this.openRegions.length;
    this.openRegions.push(true);
    try {
      build();
    } finally {
      this.openRegions[this.currentRegion] = false;
      this.region = outer;
      this.currentRegion = outerRegion;
    }
  }

  isBoolean(id: number): boolean {
    return this.kindOf(id) === Kind.boolean;
  }

  private kindOf(id: number): Kind {
    return this.kinds[id] ?? Kind.number;
  }

  private fold(
    operation: Opcode,
    first: number,
    firstKind: Kind,
    second?: number,
    secondKind?: Kind,
  ): number {
    const machine = this.machine;
    machine.reset();
    machine.push(first, firstKind === Kind.boolean ? Tag.boolean : Tag.real);
    if (second !== undefined) {
      machine.push(second, secondKind === Kind.boolean ? Tag.boolean : Tag.real);
    }
    machine.run({ codes: Uint8Array.of(operation), operands: Float64Array.of(0), length: 1 });
    const value = machine.pop();
    return this.constant(value, machine.topTag === Tag.boolean ? Kind.boolean : Kind.number);
  }

  private simplifyUnary(operation: Opcode, operand: number, kind: Kind): number | undefined {
    const inner = this.operations[operand];
    const source = this.left[operand] ?? NONE;
    if (operation === Opcode.not) {
      if (inner === Opcode.not) {
        return kind === Kind.boolean || this.fitsInt32(source) ? source : undefined;
      }
      if (kind !== Kind.boolean) return undefined;
      if (inner === Opcode.lt) return this.binary(Opcode.ge, source, this.right[operand] ?? NONE);
      if (inner === Opcode.le) return this.binary(Opcode.gt, source, this.right[operand] ?? NONE);
      return undefined;
    }
    if (kind !== Kind.number) return undefined;
    if (operation === Opcode.cvr) return operand;
    if (operation === Opcode.neg && inner === Opcode.neg) {
      return this.kindOf(source) === Kind.number ? source : undefined;
    }
    if (operation === Opcode.abs) {
      if (inner === Opcode.abs) return operand;
      if (inner === Opcode.neg) return this.unary(Opcode.abs, source);
    }
    if (this.integers[operand] !== true) return undefined;
    const inRange =
      (this.low[operand] ?? 0) >= MIN_INTEGER && (this.high[operand] ?? 0) <= MAX_INTEGER;
    if (operation === Opcode.cvi && inRange) return operand;
    if (operation === Opcode.floor || operation === Opcode.ceiling) return operand;
    if (operation === Opcode.truncate) return operand;
    if (operation === Opcode.round && this.fitsInt32(operand)) return operand;
    return undefined;
  }

  private simplifyBinary(operation: Opcode, left: number, right: number): number | undefined {
    if (operation === Opcode.add) {
      return this.keep(left, right, 0) ?? this.keep(right, left, 0);
    }
    if (operation === Opcode.mul) {
      return this.keep(left, right, 1) ?? this.keep(right, left, 1);
    }
    if (operation === Opcode.div) return this.keep(left, right, 1);
    return undefined;
  }

  private keep(kept: number, neutral: number, identity: number): number | undefined {
    if (this.kindOf(kept) !== Kind.number) return undefined;
    const value = this.constantValue(neutral);
    if (value !== identity) return undefined;
    if (identity === 0 && !Object.is(value, -0) && this.negativeZeros[kept] === true) {
      return undefined;
    }
    return kept;
  }

  private share(operation: Opcode, left: number, right: number, kind: Kind): number {
    const key = operation * OPERATION_STRIDE + (left + 1) * OPERAND_STRIDE + (right + 1);
    const found = this.known.get(key);
    if (found !== undefined && this.openRegions[this.regionOf[found] ?? 0] === true) return found;
    const id = this.add(operation, left, right, kind, rangeOf(this, operation, left, right, kind));
    this.region.push(id);
    this.known.set(key, id);
    return id;
  }

  private add(operation: Operation, left: number, right: number, kind: Kind, range: Range): number {
    const id = this.operations.length;
    if (id >= MAX_NODES) throw new UncompilableError('demasiados valores intermedios');
    this.operations.push(operation);
    this.left.push(left);
    this.right.push(right);
    this.kinds.push(kind);
    this.low.push(range.low);
    this.high.push(range.high);
    this.integers.push(range.integer);
    this.negativeZeros.push(range.negativeZero);
    this.unchecked.push(range.unchecked);
    this.regionOf.push(this.currentRegion);
    return id;
  }
}

export function operandsOf(graph: Graph, id: number): number[] {
  const operation = graph.operations[id];
  if (operation === Node.constant || operation === Node.input) return [];
  const left = graph.left[id] ?? NONE;
  const right = graph.right[id] ?? NONE;
  return right === NONE ? [left] : [left, right];
}

function isCommutative(operation: Opcode): boolean {
  return (
    operation === Opcode.add ||
    operation === Opcode.mul ||
    operation === Opcode.and ||
    operation === Opcode.or ||
    operation === Opcode.xor ||
    operation === Opcode.eq ||
    operation === Opcode.ne
  );
}

function resultKind(operation: Opcode, left: Kind, right: Kind): Kind {
  if (isComparison(operation)) return Kind.boolean;
  if (operation !== Opcode.and && operation !== Opcode.or && operation !== Opcode.xor) {
    return Kind.number;
  }
  if (left === Kind.number || right === Kind.number) return Kind.number;
  return left === Kind.boolean && right === Kind.boolean ? Kind.boolean : Kind.mixed;
}

export function isComparison(operation: Operation): boolean {
  return (
    operation === Opcode.eq ||
    operation === Opcode.ne ||
    operation === Opcode.lt ||
    operation === Opcode.le ||
    operation === Opcode.gt ||
    operation === Opcode.ge
  );
}
