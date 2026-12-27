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
import { countUp, whileTrue } from './kernel-loops.ts';
import { MAX_CROSSING_PAIRS } from './kernel-layout.ts';
import { arrays, increment, isFinite64, state } from './kernel-state.ts';

const HALF = 0.5;
const ROW_SAMPLES = 16;
const SAMPLE_HEIGHT = 1 / ROW_SAMPLES;

const width = f64.convertI32(state.width.get);

function accumulate(array: typeof arrays.rowArea, cell: Node, amount: Node): Node {
  return array.set(cell, f64.add(array.get(cell), amount));
}

const distributePiece = defineFunction({
  name: 'distributePiece',
  params: { tStart: 'f64', tEnd: 'f64', xStart: 'f64', xEnd: 'f64', sign: 'f64' },
  results: [],
  locals: {
    cell: 'i32',
    dt: 'f64',
    spanX: 'f64',
    spanT: 'f64',
    currentT: 'f64',
    currentX: 'f64',
    boundary: 'f64',
    pieceT: 'f64',
    pieceX: 'f64',
  },
  body: ({
    tStart,
    tEnd,
    xStart,
    xEnd,
    sign,
    cell,
    dt,
    spanX,
    spanT,
    currentT,
    currentX,
    boundary,
    pieceT,
    pieceX,
  }) => {
    const nextCell = i32.add(cell.get, i32.const(1));
    const interpolate = f64.add(
      tStart.get,
      f64.mul(f64.div(f64.sub(boundary.get, xStart.get), spanX.get), spanT.get),
    );
    const deposit = (edgeOfCell: Node): Node =>
      ifThen(f64.gt(dt.get, f64.const(0)), [
        accumulate(
          arrays.rowArea,
          cell.get,
          f64.mul(
            f64.mul(
              f64.mul(sign.get, dt.get),
              f64.add(f64.sub(edgeOfCell, currentX.get), f64.sub(edgeOfCell, pieceX.get)),
            ),
            f64.const(HALF),
          ),
        ),
        accumulate(arrays.rowCover, nextCell, f64.mul(sign.get, dt.get)),
      ]);
    const advance = [currentT.set(pieceT.get), currentX.set(pieceX.get)];
    const begin = [currentT.set(tStart.get), currentX.set(xStart.get)];
    return [
      ifThen(i32.eqz(f64.gt(tEnd.get, tStart.get)), [ret()]),
      ifThen(i32.and(f64.ge(xStart.get, width), f64.ge(xEnd.get, width)), [ret()]),
      ifThen(f64.eq(xStart.get, xEnd.get), [
        dt.set(f64.sub(tEnd.get, tStart.get)),
        cell.set(i32.truncSatF64(f64.floor(xStart.get))),
        accumulate(
          arrays.rowArea,
          cell.get,
          f64.mul(
            f64.mul(sign.get, dt.get),
            f64.sub(f64.add(f64.convertI32(cell.get), f64.const(1)), xStart.get),
          ),
        ),
        ifThen(i32.leS(nextCell, state.width.get), [
          accumulate(arrays.rowCover, nextCell, f64.mul(sign.get, dt.get)),
        ]),
        ret(),
      ]),
      spanX.set(f64.sub(xEnd.get, xStart.get)),
      spanT.set(f64.sub(tEnd.get, tStart.get)),
      ifThen(f64.lt(xStart.get, xEnd.get), [
        cell.set(i32.truncSatF64(f64.floor(xStart.get))),
        ...begin,
        whileTrue(i32.ltS(cell.get, state.width.get), (exit) => [
          boundary.set(f64.add(f64.convertI32(cell.get), f64.const(1))),
          ifThen(
            f64.le(xEnd.get, boundary.get),
            [pieceT.set(tEnd.get), pieceX.set(xEnd.get)],
            [pieceT.set(interpolate), pieceX.set(boundary.get)],
          ),
          dt.set(f64.sub(pieceT.get, currentT.get)),
          deposit(boundary.get),
          ...advance,
          brIf(exit, f64.ge(currentT.get, tEnd.get)),
          increment(cell),
        ]),
        ret(),
      ]),
      ifThen(i32.eqz(f64.gt(xStart.get, xEnd.get)), [ret()]),
      cell.set(i32.sub(i32.truncSatF64(f64.ceil(xStart.get)), i32.const(1))),
      ifThen(i32.geS(cell.get, state.width.get), [
        cell.set(i32.sub(state.width.get, i32.const(1))),
      ]),
      ...begin,
      whileTrue(i32.geS(cell.get, i32.const(0)), (exit) => [
        boundary.set(f64.convertI32(cell.get)),
        ifThen(
          f64.ge(xEnd.get, boundary.get),
          [pieceT.set(tEnd.get), pieceX.set(xEnd.get)],
          [pieceT.set(interpolate), pieceX.set(boundary.get)],
        ),
        dt.set(f64.sub(pieceT.get, currentT.get)),
        deposit(f64.convertI32(nextCell)),
        ...advance,
        brIf(exit, f64.ge(currentT.get, tEnd.get)),
        cell.set(i32.sub(cell.get, i32.const(1))),
      ]),
    ];
  },
});

function clampX(x: Local): Node {
  return select(
    f64.const(0),
    select(width, x.get, f64.ge(x.get, width)),
    f64.le(x.get, f64.const(0)),
  );
}

const contributeEdge = defineFunction({
  name: 'contributeEdge',
  params: { edge: 'i32', ya: 'f64', yb: 'f64', row: 'f64', sign: 'f64' },
  results: [],
  locals: {
    xa: 'f64',
    xb: 'f64',
    t0: 'f64',
    t1: 'f64',
    clampedA: 'f64',
    clampedB: 'f64',
    deltaX: 'f64',
    timePerX: 'f64',
    zeroCrossing: 'f64',
    widthCrossing: 'f64',
    hasZero: 'i32',
    hasWidth: 'i32',
  },
  body: ({
    edge,
    ya,
    yb,
    row,
    sign,
    xa,
    xb,
    t0,
    t1,
    clampedA,
    clampedB,
    deltaX,
    timePerX,
    zeroCrossing,
    widthCrossing,
    hasZero,
    hasWidth,
  }) => {
    const piece = (from: Node, to: Node, xFrom: Node, xTo: Node): Node =>
      call(distributePiece.name, [from, to, xFrom, xTo, sign.get]);
    const straddles = (limit: Node): Node =>
      i32.or(
        i32.and(f64.lt(xa.get, limit), f64.gt(xb.get, limit)),
        i32.and(f64.gt(xa.get, limit), f64.lt(xb.get, limit)),
      );
    const within = (value: Local): Node =>
      i32.and(f64.gt(value.get, t0.get), f64.lt(value.get, t1.get));
    const zero = f64.const(0);
    return [
      xa.set(call('edgeXAt', [edge.get, ya.get])),
      xb.set(call('edgeXAt', [edge.get, yb.get])),
      ifThen(i32.eqz(i32.and(isFinite64(xa.get), isFinite64(xb.get))), [ret()]),
      t0.set(f64.sub(ya.get, row.get)),
      t1.set(f64.sub(yb.get, row.get)),
      clampedA.set(clampX(xa)),
      clampedB.set(clampX(xb)),
      deltaX.set(f64.sub(xb.get, xa.get)),
      ifThen(f64.eq(deltaX.get, zero), [piece(t0.get, t1.get, clampedA.get, clampedB.get), ret()]),
      timePerX.set(f64.div(f64.sub(t1.get, t0.get), deltaX.get)),
      zeroCrossing.set(
        select(
          f64.sub(t0.get, f64.mul(xa.get, timePerX.get)),
          f64.const(Number.NaN),
          straddles(zero),
        ),
      ),
      widthCrossing.set(
        select(
          f64.add(t0.get, f64.mul(f64.sub(width, xa.get), timePerX.get)),
          f64.const(Number.NaN),
          straddles(width),
        ),
      ),
      hasZero.set(within(zeroCrossing)),
      hasWidth.set(within(widthCrossing)),
      ifThen(i32.and(hasZero.get, hasWidth.get), [
        ifThen(
          f64.lt(zeroCrossing.get, widthCrossing.get),
          [
            piece(t0.get, zeroCrossing.get, clampedA.get, zero),
            piece(zeroCrossing.get, widthCrossing.get, zero, width),
            piece(widthCrossing.get, t1.get, width, clampedB.get),
          ],
          [
            piece(t0.get, widthCrossing.get, clampedA.get, width),
            piece(widthCrossing.get, zeroCrossing.get, width, zero),
            piece(zeroCrossing.get, t1.get, zero, clampedB.get),
          ],
        ),
        ret(),
      ]),
      ifThen(hasZero.get, [
        piece(t0.get, zeroCrossing.get, clampedA.get, zero),
        piece(zeroCrossing.get, t1.get, zero, clampedB.get),
        ret(),
      ]),
      ifThen(hasWidth.get, [
        piece(t0.get, widthCrossing.get, clampedA.get, width),
        piece(widthCrossing.get, t1.get, width, clampedB.get),
        ret(),
      ]),
      piece(t0.get, t1.get, clampedA.get, clampedB.get),
    ];
  },
});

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

const addSampleEdge = defineFunction({
  name: 'addSampleEdge',
  params: { index: 'i32', startT: 'f64', endT: 'f64', sign: 'f64' },
  results: [],
  locals: { x: 'f64' },
  body: ({ index, startT, endT, sign, x }) => [
    x.set(arrays.keys.get(index.get)),
    x.set(clampX(x)),
    call(distributePiece.name, [startT.get, endT.get, x.get, x.get, sign.get]),
  ],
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
