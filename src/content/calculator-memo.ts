import { defineFunction, type FunctionDefinition } from '../wasm/function.ts';
import { call, f64, i32, ifThen, ret } from '../wasm/instructions.ts';
import type { Operation } from './calculator-graph.ts';
import { Opcode } from './calculator-program.ts';

const MEMOIZED = ['sin', 'cos', 'ln', 'log'] as const;
const ENTRY_BITS = 8;
const ENTRIES = 1 << ENTRY_BITS;
const ENTRY_BYTES = 16;
const HIGH_WORD = 4;
const RESULT = 8;
const HASH_MULTIPLIER = 0x9e3779b1 | 0;
const HASH_SHIFT = 32 - ENTRY_BITS;

type MemoizedName = (typeof MEMOIZED)[number];

type MemoTable = {
  readonly name: MemoizedName;
  readonly address: number;
};

export type Memo = {
  readonly tables: readonly MemoTable[];
  readonly scratch: number;
  readonly end: number;
};

export function planMemo(operations: readonly Operation[], start: number): Memo {
  const scratch = Math.ceil(start / ENTRY_BYTES) * ENTRY_BYTES;
  let end = scratch + ENTRY_BYTES;
  const tables: MemoTable[] = [];
  for (const name of MEMOIZED) {
    if (!operations.includes(Opcode[name])) continue;
    tables.push({ name, address: end });
    end += ENTRIES * ENTRY_BYTES;
  }
  return { tables, scratch, end };
}

export function seedMemo(
  memo: Memo,
  records: Float64Array,
  functions: Readonly<Record<MemoizedName, (value: number) => number>>,
): void {
  for (const { name, address } of memo.tables) {
    const atZero = functions[name](0);
    for (let entry = 0; entry < ENTRIES; entry++) {
      const result = address + entry * ENTRY_BYTES + RESULT;
      records[result / Float64Array.BYTES_PER_ELEMENT] = atZero;
    }
  }
}

export function memoFunctions(memo: Memo): FunctionDefinition[] {
  return memo.tables.map(({ name, address }) => lookup(name, address, memo.scratch));
}

function lookup(name: MemoizedName, table: number, scratch: number): FunctionDefinition {
  return defineFunction({
    name: `memo_${name}`,
    params: { argument: 'f64' },
    results: ['f64'],
    locals: { low: 'i32', high: 'i32', entry: 'i32', result: 'f64' },
    body: ({ argument, low, high, entry, result }) => {
      const at = i32.const(scratch);
      const hash = i32.mul(i32.xor(low.get, high.get), i32.const(HASH_MULTIPLIER));
      const slot = i32.and(i32.shrS(hash, i32.const(HASH_SHIFT)), i32.const(ENTRIES - 1));
      return [
        f64.store(at, argument.get),
        low.set(i32.load(at)),
        high.set(i32.load(at, HIGH_WORD)),
        entry.set(i32.add(i32.mul(slot, i32.const(ENTRY_BYTES)), i32.const(table))),
        ifThen(i32.eq(i32.load(entry.get), low.get), [
          ifThen(i32.eq(i32.load(entry.get, HIGH_WORD), high.get), [
            ret(f64.load(entry.get, RESULT)),
          ]),
        ]),
        result.set(call(name, [argument.get])),
        i32.store(entry.get, low.get),
        i32.store(entry.get, high.get, HIGH_WORD),
        f64.store(entry.get, result.get, RESULT),
        ret(result.get),
      ];
    },
  });
}
