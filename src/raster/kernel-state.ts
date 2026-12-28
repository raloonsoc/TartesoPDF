import { f64, type Global, i32, type Local, type Node } from '../wasm/instructions.ts';
import { declareGlobals } from '../wasm/module.ts';
import { ARRAY_NAMES, type ArrayName } from './kernel-layout.ts';

const STATE_NAMES = [
  'width',
  'height',
  'evenOdd',
  'edgeCount',
  'minRow',
  'maxRow',
  'rowSpan',
  'minColumn',
  'maxColumn',
  'rowOffset',
  'activeCount',
  'stripeIndex',
  'stripeCount',
  'stripeOffset',
] as const;

type StateName = (typeof STATE_NAMES)[number];

const names = [...ARRAY_NAMES, ...STATE_NAMES];
export const GLOBAL_COUNT = names.length;
const globals = declareGlobals(GLOBAL_COUNT);

function globalFor(name: ArrayName | StateName): Global {
  const global = globals[names.indexOf(name)];
  if (global === undefined) throw new RangeError(`No existe el global ${name}`);
  return global;
}

export const state = {
  width: globalFor('width'),
  height: globalFor('height'),
  evenOdd: globalFor('evenOdd'),
  edgeCount: globalFor('edgeCount'),
  minRow: globalFor('minRow'),
  maxRow: globalFor('maxRow'),
  rowSpan: globalFor('rowSpan'),
  minColumn: globalFor('minColumn'),
  maxColumn: globalFor('maxColumn'),
  rowOffset: globalFor('rowOffset'),
  activeCount: globalFor('activeCount'),
  stripeIndex: globalFor('stripeIndex'),
  stripeCount: globalFor('stripeCount'),
  stripeOffset: globalFor('stripeOffset'),
};

export function arrayBase(name: ArrayName): Global {
  return globalFor(name);
}

export type NumberArray = {
  get(index: Node): Node;
  set(index: Node, value: Node): Node;
  address(index: Node): Node;
};

function typedArray(
  name: ArrayName,
  shift: number,
  loader: (address: Node) => Node,
  storer: (address: Node, value: Node) => Node,
): NumberArray {
  const base = globalFor(name);
  const address = (index: Node): Node =>
    shift === 0 ? i32.add(base.get, index) : i32.add(base.get, i32.shl(index, i32.const(shift)));
  return {
    address,
    get: (index) => loader(address(index)),
    set: (index, value) => storer(address(index), value),
  };
}

const doubles = (name: ArrayName): NumberArray => typedArray(name, 3, f64.load, f64.store);
const integers = (name: ArrayName): NumberArray => typedArray(name, 2, i32.load, i32.store);

export const arrays = {
  x0: doubles('x0'),
  y0: doubles('y0'),
  x1: doubles('x1'),
  y1: doubles('y1'),
  direction: typedArray('direction', 0, i32.loadByte, i32.storeByte),
  rowArea: doubles('rowArea'),
  rowCover: doubles('rowCover'),
  splitYs: doubles('splitYs'),
  rowHead: integers('rowHead'),
  nextEdge: integers('nextEdge'),
  endRow: integers('endRow'),
  rowPos: integers('rowPos'),
  activeEdges: integers('activeEdges'),
  rowEdges: integers('rowEdges'),
  sweepActive: integers('sweepActive'),
  bandEdges: integers('bandEdges'),
  keys: doubles('keys'),
  xTop: doubles('xTop'),
  xBottom: doubles('xBottom'),
  eventY: doubles('eventY'),
  eventEdge: integers('eventEdge'),
  eventKind: integers('eventKind'),
};

export function increment(local: Local, by = 1): Node {
  return local.set(i32.add(local.get, i32.const(by)));
}

export function isFinite64(value: Node): Node {
  return f64.eq(f64.sub(value, value), f64.const(0));
}
