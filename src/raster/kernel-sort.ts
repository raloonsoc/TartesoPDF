import { defineFunction, type FunctionDefinition, type ValueType } from '../wasm/function.ts';
import { call, f64, i32, ifThen, localAt, type Node, ret } from '../wasm/instructions.ts';
import { whileTrue } from './kernel-loops.ts';
import { arrays, type NumberArray } from './kernel-state.ts';

type Swappable = { readonly array: NumberArray; readonly type: 'i32' | 'f64' };

function heapSort(
  name: string,
  keys: NumberArray,
  companions: readonly Swappable[],
): readonly FunctionDefinition[] {
  const all: readonly Swappable[] = [{ array: keys, type: 'f64' }, ...companions];
  const swap: FunctionDefinition = {
    name: `${name}Swap`,
    params: ['i32', 'i32'],
    results: [],
    locals: all.map((entry): ValueType => entry.type),
    body: () => {
      const first = localAt(0);
      const second = localAt(1);
      return all.flatMap((entry, index) => {
        const holder = localAt(index + 2);
        return [
          holder.set(entry.array.get(first.get)),
          entry.array.set(first.get, entry.array.get(second.get)),
          entry.array.set(second.get, holder.get),
        ];
      });
    },
  };
  const sift = defineFunction({
    name: `${name}Sift`,
    params: { root: 'i32', count: 'i32' },
    results: [],
    locals: { child: 'i32', right: 'i32' },
    body: ({ root, count, child, right }) => [
      whileTrue(i32.const(1), () => [
        child.set(i32.add(i32.shl(root.get, i32.const(1)), i32.const(1))),
        ifThen(i32.geS(child.get, count.get), [ret()]),
        right.set(i32.add(child.get, i32.const(1))),
        ifThen(i32.ltS(right.get, count.get), [
          ifThen(f64.gt(keys.get(right.get), keys.get(child.get)), [child.set(right.get)]),
        ]),
        ifThen(f64.le(keys.get(child.get), keys.get(root.get)), [ret()]),
        call(swap.name, [root.get, child.get]),
        root.set(child.get),
      ]),
    ],
  });
  const sort = defineFunction({
    name,
    params: { count: 'i32' },
    results: [],
    locals: { position: 'i32' },
    body: ({ count, position }) => {
      const descending = (from: Node, floor: number, body: readonly Node[]): Node[] => [
        position.set(from),
        whileTrue(i32.geS(position.get, i32.const(floor)), () => [
          ...body,
          position.set(i32.sub(position.get, i32.const(1))),
        ]),
      ];
      return [
        ...descending(i32.sub(i32.shrS(count.get, i32.const(1)), i32.const(1)), 0, [
          call(sift.name, [position.get, count.get]),
        ]),
        ...descending(i32.sub(count.get, i32.const(1)), 1, [
          call(swap.name, [i32.const(0), position.get]),
          call(sift.name, [i32.const(0), position.get]),
        ]),
      ];
    },
  });
  return [swap, sift, sort];
}

export const sortFunctions: readonly FunctionDefinition[] = [
  ...heapSort('sortBand', arrays.keys, [{ array: arrays.bandEdges, type: 'i32' }]),
  ...heapSort('sortEvents', arrays.eventY, [
    { array: arrays.eventEdge, type: 'i32' },
    { array: arrays.eventKind, type: 'i32' },
  ]),
  ...heapSort('sortSplits', arrays.splitYs, []),
];
