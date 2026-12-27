import { defineFunction } from '../wasm/function.ts';
import {
  brIf,
  call,
  f64,
  i32,
  ifThen,
  type Local,
  type Node,
  select,
} from '../wasm/instructions.ts';
import { countUp } from './kernel-loops.ts';
import { MAX_CROSSING_PAIRS } from './kernel-layout.ts';
import { addSampleEdge, contributeEdge, distributePiece } from './kernel-area.ts';
import { arrays, increment, state } from './kernel-state.ts';

const HALF = 0.5;
const ROW_SAMPLES = 16;
const SAMPLE_HEIGHT = 1 / ROW_SAMPLES;

function eachWinding(
  index: Local,
  edge: Local,
  winding: Local,
  before: Local,
  count: Node,
  apply: (sign: Node) => Node,
): Node {
  return ifThen(
    state.evenOdd.get,
    [
      countUp(index, i32.const(0), count, () => [
        edge.set(arrays.bandEdges.get(index.get)),
        apply(select(f64.const(1), f64.const(-1), i32.eqz(i32.and(index.get, i32.const(1))))),
      ]),
    ],
    [
      winding.set(i32.const(0)),
      countUp(index, i32.const(0), count, () => [
        edge.set(arrays.bandEdges.get(index.get)),
        before.set(winding.get),
        winding.set(i32.add(winding.get, arrays.direction.get(edge.get))),
        ifThen(
          i32.and(i32.eqz(before.get), i32.ne(winding.get, i32.const(0))),
          [apply(f64.const(1))],
          [
            ifThen(i32.and(i32.ne(before.get, i32.const(0)), i32.eqz(winding.get)), [
              apply(f64.const(-1)),
            ]),
          ],
        ),
      ]),
    ],
  );
}

const processSubBand = defineFunction({
  name: 'processSubBand',
  params: { activeCount: 'i32', ya: 'f64', yb: 'f64', row: 'f64' },
  results: [],
  locals: { index: 'i32', edge: 'i32', winding: 'i32', before: 'i32', center: 'f64' },
  body: ({ activeCount, ya, yb, row, index, edge, winding, before, center }) => [
    center.set(f64.div(f64.add(ya.get, yb.get), f64.const(2))),
    countUp(index, i32.const(0), activeCount.get, () => [
      edge.set(arrays.sweepActive.get(index.get)),
      arrays.bandEdges.set(index.get, edge.get),
      arrays.keys.set(index.get, call('edgeXAt', [edge.get, center.get])),
    ]),
    call('sortBand', [activeCount.get]),
    eachWinding(index, edge, winding, before, activeCount.get, (sign) =>
      call(contributeEdge.name, [edge.get, ya.get, yb.get, row.get, sign]),
    ),
  ],
});

const processBand = defineFunction({
  name: 'processBand',
  params: { activeCount: 'i32', ya: 'f64', yb: 'f64', row: 'f64' },
  results: [],
  locals: {
    index: 'i32',
    edge: 'i32',
    first: 'i32',
    second: 'i32',
    splitCount: 'i32',
    topFirst: 'f64',
    bottomFirst: 'f64',
    topDifference: 'f64',
    bottomDifference: 'f64',
    crossingY: 'f64',
    start: 'f64',
  },
  body: ({
    activeCount,
    ya,
    yb,
    row,
    index,
    edge,
    first,
    second,
    splitCount,
    topFirst,
    bottomFirst,
    topDifference,
    bottomDifference,
    crossingY,
    start,
  }) => {
    const zero = f64.const(0);
    const subBand = (to: Node): Node =>
      call(processSubBand.name, [activeCount.get, start.get, to, row.get]);
    return [
      countUp(index, i32.const(0), activeCount.get, () => [
        edge.set(arrays.sweepActive.get(index.get)),
        arrays.bandEdges.set(index.get, edge.get),
        arrays.xTop.set(index.get, call('edgeXAt', [edge.get, ya.get])),
        arrays.xBottom.set(index.get, call('edgeXAt', [edge.get, yb.get])),
      ]),
      splitCount.set(i32.const(0)),
      countUp(first, i32.const(0), activeCount.get, () => [
        topFirst.set(arrays.xTop.get(first.get)),
        bottomFirst.set(arrays.xBottom.get(first.get)),
        countUp(second, i32.add(first.get, i32.const(1)), activeCount.get, (next) => [
          topDifference.set(f64.sub(topFirst.get, arrays.xTop.get(second.get))),
          bottomDifference.set(f64.sub(bottomFirst.get, arrays.xBottom.get(second.get))),
          brIf(
            next,
            i32.eqz(
              i32.or(
                i32.and(f64.lt(topDifference.get, zero), f64.gt(bottomDifference.get, zero)),
                i32.and(f64.gt(topDifference.get, zero), f64.lt(bottomDifference.get, zero)),
              ),
            ),
          ),
          crossingY.set(
            f64.add(
              ya.get,
              f64.mul(
                f64.div(topDifference.get, f64.sub(topDifference.get, bottomDifference.get)),
                f64.sub(yb.get, ya.get),
              ),
            ),
          ),
          ifThen(
            i32.and(
              i32.and(f64.gt(crossingY.get, ya.get), f64.lt(crossingY.get, yb.get)),
              i32.ltS(splitCount.get, i32.const(MAX_CROSSING_PAIRS)),
            ),
            [arrays.splitYs.set(splitCount.get, crossingY.get), increment(splitCount)],
          ),
        ]),
      ]),
      ifThen(i32.gtS(splitCount.get, i32.const(0)), [call('sortSplits', [splitCount.get])]),
      start.set(ya.get),
      countUp(index, i32.const(0), splitCount.get, () => [
        crossingY.set(arrays.splitYs.get(index.get)),
        ifThen(f64.gt(crossingY.get, start.get), [
          subBand(crossingY.get),
          start.set(crossingY.get),
        ]),
      ]),
      ifThen(f64.gt(yb.get, start.get), [subBand(yb.get)]),
    ];
  },
});

const sampleRow = defineFunction({
  name: 'sampleRow',
  params: { rowCount: 'i32', row: 'f64' },
  results: [],
  locals: {
    sample: 'i32',
    index: 'i32',
    edge: 'i32',
    count: 'i32',
    winding: 'i32',
    before: 'i32',
    centerY: 'f64',
    startT: 'f64',
    endT: 'f64',
  },
  body: ({ rowCount, row, sample, index, edge, count, winding, before, centerY, startT, endT }) => [
    countUp(sample, i32.const(0), i32.const(ROW_SAMPLES), (next) => [
      centerY.set(
        f64.add(
          row.get,
          f64.mul(f64.add(f64.convertI32(sample.get), f64.const(HALF)), f64.const(SAMPLE_HEIGHT)),
        ),
      ),
      startT.set(f64.mul(f64.convertI32(sample.get), f64.const(SAMPLE_HEIGHT))),
      endT.set(f64.add(startT.get, f64.const(SAMPLE_HEIGHT))),
      count.set(i32.const(0)),
      countUp(index, i32.const(0), rowCount.get, () => [
        edge.set(arrays.rowEdges.get(index.get)),
        ifThen(
          i32.and(
            f64.le(arrays.y0.get(edge.get), centerY.get),
            f64.lt(centerY.get, arrays.y1.get(edge.get)),
          ),
          [
            arrays.bandEdges.set(count.get, edge.get),
            arrays.keys.set(count.get, call('edgeXAt', [edge.get, centerY.get])),
            increment(count),
          ],
        ),
      ]),
      brIf(next, i32.eqz(count.get)),
      call('charge', [count.get]),
      call('sortBand', [count.get]),
      eachWinding(index, edge, winding, before, count.get, (sign) =>
        call(addSampleEdge.name, [index.get, startT.get, endT.get, sign]),
      ),
    ]),
  ],
});

export const sweepFunctions = [
  distributePiece,
  contributeEdge,
  processSubBand,
  processBand,
  addSampleEdge,
  sampleRow,
];
