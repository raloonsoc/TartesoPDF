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
import { whileTrue } from './kernel-loops.ts';
import { arrays, increment, isFinite64, state } from './kernel-state.ts';

const HALF = 0.5;

const width = f64.convertI32(state.width.get);

function accumulate(array: typeof arrays.rowArea, cell: Node, amount: Node): Node {
  return array.set(cell, f64.add(array.get(cell), amount));
}

export const distributePiece = defineFunction({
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

export const contributeEdge = defineFunction({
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

export const addSampleEdge = defineFunction({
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
