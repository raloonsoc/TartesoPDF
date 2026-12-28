import { defineFunction } from '../wasm/function.ts';
import {
  brIf,
  call,
  f64,
  i32,
  ifThen,
  type Local,
  type Node,
  ret,
  select,
} from '../wasm/instructions.ts';
import { addSampleEdge, contributeEdge, distributePiece } from './kernel-area.ts';
import { MAX_CROSSING_PAIRS } from './kernel-layout.ts';
import { countUp } from './kernel-loops.ts';
import { arrays, increment, state } from './kernel-state.ts';

const HALF = 0.5;
const ROW_SAMPLES = 16;
const MAX_ROW_BREAKS = 32;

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

const sampleLine = defineFunction({
  name: 'sampleLine',
  params: { rowCount: 'i32', centerY: 'f64', startT: 'f64', endT: 'f64' },
  results: [],
  locals: { index: 'i32', edge: 'i32', count: 'i32', winding: 'i32', before: 'i32' },
  body: ({ rowCount, centerY, startT, endT, index, edge, count, winding, before }) => [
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
    ifThen(i32.eqz(count.get), [ret()]),
    call('charge', [count.get]),
    call('sortBand', [count.get]),
    eachWinding(index, edge, winding, before, count.get, (sign) =>
      call(addSampleEdge.name, [index.get, startT.get, endT.get, sign]),
    ),
  ],
});

const collectBreaks = defineFunction({
  name: 'collectBreaks',
  params: { eventCount: 'i32', top: 'f64' },
  results: ['i32'],
  locals: { index: 'i32', known: 'i32', count: 'i32', y: 'f64' },
  body: ({ eventCount, top, index, known, count, y }) => [
    arrays.splitYs.set(i32.const(0), top.get),
    count.set(i32.const(1)),
    countUp(index, i32.const(0), eventCount.get, (next) => [
      y.set(arrays.eventY.get(index.get)),
      countUp(known, i32.const(0), count.get, () => [
        brIf(next, f64.eq(arrays.splitYs.get(known.get), y.get)),
      ]),
      ifThen(i32.geS(count.get, i32.const(MAX_ROW_BREAKS)), [ret(i32.const(1))]),
      arrays.splitYs.set(count.get, y.get),
      increment(count),
    ]),
    call('sortSplits', [count.get]),
    count.get,
  ],
});

const sampleRow = defineFunction({
  name: 'sampleRow',
  params: { rowCount: 'i32', eventCount: 'i32', row: 'f64' },
  results: [],
  locals: {
    breaks: 'i32',
    band: 'i32',
    sample: 'i32',
    samples: 'i32',
    from: 'f64',
    to: 'f64',
    height: 'f64',
    startT: 'f64',
  },
  body: ({
    rowCount,
    eventCount,
    row,
    breaks,
    band,
    sample,
    samples,
    from,
    to,
    height,
    startT,
  }) => [
    breaks.set(call(collectBreaks.name, [eventCount.get, row.get])),
    arrays.splitYs.set(breaks.get, f64.add(row.get, f64.const(1))),
    countUp(band, i32.const(0), breaks.get, () => [
      from.set(arrays.splitYs.get(band.get)),
      to.set(arrays.splitYs.get(i32.add(band.get, i32.const(1)))),
      samples.set(
        i32.truncSatF64(f64.ceil(f64.mul(f64.sub(to.get, from.get), f64.const(ROW_SAMPLES)))),
      ),
      height.set(f64.div(f64.sub(to.get, from.get), f64.convertI32(samples.get))),
      from.set(f64.sub(from.get, row.get)),
      countUp(sample, i32.const(0), samples.get, () => [
        startT.set(f64.add(from.get, f64.mul(f64.convertI32(sample.get), height.get))),
        call(sampleLine.name, [
          rowCount.get,
          f64.add(row.get, f64.add(startT.get, f64.mul(height.get, f64.const(HALF)))),
          startT.get,
          f64.add(startT.get, height.get),
        ]),
      ]),
    ]),
  ],
});

export const sweepFunctions = [
  distributePiece,
  contributeEdge,
  processSubBand,
  processBand,
  addSampleEdge,
  sampleLine,
  collectBreaks,
  sampleRow,
];
