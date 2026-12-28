import { defineFunction, type FunctionDefinition } from '../wasm/function.ts';
import {
  brIf,
  call,
  f64,
  i32,
  ifThen,
  localAt,
  memory,
  type Node,
  ret,
} from '../wasm/instructions.ts';
import { ARRAY_NAMES, MAX_CROSSING_PAIRS } from './kernel-layout.ts';
import { countUp, whileTrue } from './kernel-loops.ts';
import { arrayBase, arrays, increment, isFinite64, state } from './kernel-state.ts';
import { STRIPE_SHIFT } from './surface.ts';

const ROW_EDGE_WORK = 16;
const MAX_ROW_WORK = 4096;
const MAX_EXACT_EDGES = Math.floor((1 + Math.sqrt(1 + 8 * MAX_CROSSING_PAIRS)) / 2);
const HEADER_MIN_COLUMN = 0;
const HEADER_MAX_COLUMN = 4;

const ownsRow = (row: Node) =>
  i32.eq(
    i32.remS(
      i32.shrS(i32.add(row, state.stripeOffset.get), i32.const(STRIPE_SHIFT)),
      state.stripeCount.get,
    ),
    state.stripeIndex.get,
  );

const configure: FunctionDefinition = {
  name: 'configure',
  params: ARRAY_NAMES.map(() => 'i32' as const),
  results: [],
  locals: [],
  body: () => ARRAY_NAMES.map((name, index) => arrayBase(name).set(localAt(index).get)),
};

const begin = defineFunction({
  name: 'begin',
  params: {
    edgeCount: 'i32',
    width: 'i32',
    height: 'i32',
    evenOdd: 'i32',
    rowStart: 'i32',
    rowEnd: 'i32',
    stripeIndex: 'i32',
    stripeCount: 'i32',
    stripeOffset: 'i32',
  },
  results: ['i32'],
  locals: {
    edge: 'i32',
    bucket: 'i32',
    y0: 'f64',
    y1: 'f64',
    topY: 'f64',
    bottomY: 'f64',
    topX: 'f64',
    bottomX: 'f64',
    start: 'f64',
    end: 'f64',
  },
  body: ({
    edgeCount,
    width,
    height,
    evenOdd,
    rowStart,
    rowEnd,
    stripeIndex,
    stripeCount,
    stripeOffset,
    edge,
    bucket,
    y0,
    y1,
    topY,
    bottomY,
    topX,
    bottomX,
    start,
    end,
  }) => {
    const minRow = f64.convertI32(state.minRow.get);
    const maxRow = f64.convertI32(state.maxRow.get);
    const floatWidth = f64.convertI32(width.get);
    const floatHeight = f64.convertI32(height.get);
    return [
      state.edgeCount.set(edgeCount.get),
      state.width.set(width.get),
      state.height.set(height.get),
      state.evenOdd.set(evenOdd.get),
      state.stripeIndex.set(stripeIndex.get),
      state.stripeCount.set(stripeCount.get),
      state.stripeOffset.set(stripeOffset.get),
      ifThen(i32.eqz(call('computeBounds', [])), [ret(i32.const(0))]),
      ifThen(i32.ltS(state.minRow.get, rowStart.get), [state.minRow.set(rowStart.get)]),
      ifThen(i32.gtS(state.maxRow.get, rowEnd.get), [state.maxRow.set(rowEnd.get)]),
      ifThen(i32.leS(state.maxRow.get, state.minRow.get), [ret(i32.const(0))]),
      state.rowSpan.set(i32.sub(state.maxRow.get, state.minRow.get)),
      memory.fill(
        arrayBase('rowHead').get,
        i32.const(0xff),
        i32.shl(state.rowSpan.get, i32.const(2)),
      ),
      memory.fill(arrayBase('rowPos').get, i32.const(0), i32.shl(edgeCount.get, i32.const(2))),
      countUp(edge, i32.const(0), edgeCount.get, (next) => [
        y0.set(arrays.y0.get(edge.get)),
        y1.set(arrays.y1.get(edge.get)),
        topY.set(f64.max(y0.get, minRow)),
        bottomY.set(f64.min(y1.get, maxRow)),
        brIf(next, i32.eqz(f64.gt(bottomY.get, topY.get))),
        topX.set(call('edgeXAt', [edge.get, topY.get])),
        bottomX.set(call('edgeXAt', [edge.get, bottomY.get])),
        brIf(next, i32.eqz(i32.and(isFinite64(topX.get), isFinite64(bottomX.get)))),
        brIf(next, f64.ge(f64.min(topX.get, bottomX.get), floatWidth)),
        ifThen(
          f64.le(y0.get, f64.const(0)),
          [start.set(f64.const(0))],
          [start.set(f64.floor(y0.get))],
        ),
        ifThen(f64.lt(start.get, minRow), [start.set(minRow)]),
        ifThen(f64.ge(y1.get, floatHeight), [end.set(floatHeight)], [end.set(f64.ceil(y1.get))]),
        ifThen(f64.gt(end.get, maxRow), [end.set(maxRow)]),
        brIf(next, f64.ge(start.get, end.get)),
        bucket.set(i32.sub(i32.truncSatF64(start.get), state.minRow.get)),
        brIf(
          next,
          i32.or(i32.ltS(bucket.get, i32.const(0)), i32.geS(bucket.get, state.rowSpan.get)),
        ),
        arrays.endRow.set(edge.get, i32.truncSatF64(end.get)),
        arrays.nextEdge.set(edge.get, arrays.rowHead.get(bucket.get)),
        arrays.rowHead.set(bucket.get, edge.get),
      ]),
      state.rowOffset.set(i32.const(0)),
      state.activeCount.set(i32.const(0)),
      i32.store(i32.const(HEADER_MIN_COLUMN), state.minColumn.get),
      i32.store(i32.const(HEADER_MAX_COLUMN), state.maxColumn.get),
      i32.const(1),
    ];
  },
});

const nextRow = defineFunction({
  name: 'nextRow',
  params: {},
  results: ['i32'],
  locals: {
    row: 'i32',
    edge: 'i32',
    index: 'i32',
    rowCount: 'i32',
    eventCount: 'i32',
    sweepCount: 'i32',
    write: 'i32',
    bands: 'i32',
    fallback: 'i32',
    eventIndex: 'i32',
    position: 'i32',
    last: 'i32',
    moved: 'i32',
    top: 'f64',
    below: 'f64',
    y0: 'f64',
    y1: 'f64',
    topX: 'f64',
    bottomX: 'f64',
    bandY: 'f64',
    nextY: 'f64',
    candidate: 'f64',
  },
  body: ({
    row,
    edge,
    index,
    rowCount,
    eventCount,
    sweepCount,
    write,
    bands,
    fallback,
    eventIndex,
    position,
    last,
    moved,
    top,
    below,
    y0,
    y1,
    topX,
    bottomX,
    bandY,
    nextY,
    candidate,
  }) => {
    const floatWidth = f64.convertI32(state.width.get);
    const addEvent = (at: typeof y0, kind: number) => [
      arrays.eventY.set(eventCount.get, at.get),
      arrays.eventEdge.set(eventCount.get, edge.get),
      arrays.eventKind.set(eventCount.get, i32.const(kind)),
      increment(eventCount),
    ];
    const activate = [
      arrays.rowPos.set(edge.get, sweepCount.get),
      arrays.sweepActive.set(sweepCount.get, edge.get),
      increment(sweepCount),
    ];
    const clearRow = (name: 'rowArea' | 'rowCover') =>
      memory.fill(
        arrays[name].address(state.minColumn.get),
        i32.const(0),
        i32.shl(i32.sub(state.maxColumn.get, state.minColumn.get), i32.const(3)),
      );
    return [
      whileTrue(i32.ltS(state.rowOffset.get, state.rowSpan.get), () => [
        row.set(i32.add(state.minRow.get, state.rowOffset.get)),
        top.set(f64.convertI32(row.get)),
        below.set(f64.add(top.get, f64.const(1))),
        edge.set(arrays.rowHead.get(state.rowOffset.get)),
        whileTrue(i32.ne(edge.get, i32.const(-1)), () => [
          arrays.activeEdges.set(state.activeCount.get, edge.get),
          state.activeCount.set(i32.add(state.activeCount.get, i32.const(1))),
          edge.set(arrays.nextEdge.get(edge.get)),
        ]),
        rowCount.set(i32.const(0)),
        countUp(index, i32.const(0), state.activeCount.get, (next) => [
          edge.set(arrays.activeEdges.get(index.get)),
          y0.set(arrays.y0.get(edge.get)),
          y1.set(arrays.y1.get(edge.get)),
          topX.set(call('edgeXAt', [edge.get, f64.max(y0.get, top.get)])),
          bottomX.set(call('edgeXAt', [edge.get, f64.min(y1.get, below.get)])),
          brIf(next, i32.eqz(i32.and(isFinite64(topX.get), isFinite64(bottomX.get)))),
          brIf(next, i32.and(f64.ge(topX.get, floatWidth), f64.ge(bottomX.get, floatWidth))),
          arrays.rowEdges.set(rowCount.get, edge.get),
          increment(rowCount),
        ]),
        write.set(i32.const(0)),
        countUp(index, i32.const(0), state.activeCount.get, () => [
          edge.set(arrays.activeEdges.get(index.get)),
          ifThen(i32.gtS(arrays.endRow.get(edge.get), i32.add(row.get, i32.const(1))), [
            arrays.activeEdges.set(write.get, edge.get),
            increment(write),
          ]),
        ]),
        state.activeCount.set(write.get),
        state.rowOffset.set(i32.add(state.rowOffset.get, i32.const(1))),
        ifThen(rowCount.get, [
          call('charge', [
            i32.sub(
              i32.add(i32.mul(rowCount.get, i32.const(ROW_EDGE_WORK)), state.maxColumn.get),
              state.minColumn.get,
            ),
          ]),
          ifThen(ownsRow(row.get), [
            sweepCount.set(i32.const(0)),
            eventCount.set(i32.const(0)),
            countUp(index, i32.const(0), rowCount.get, () => [
              edge.set(arrays.rowEdges.get(index.get)),
              y0.set(arrays.y0.get(edge.get)),
              y1.set(arrays.y1.get(edge.get)),
              ifThen(f64.le(y0.get, top.get), activate, [
                ifThen(f64.lt(y0.get, below.get), addEvent(y0, 1)),
              ]),
              ifThen(i32.and(f64.gt(y1.get, top.get), f64.lt(y1.get, below.get)), addEvent(y1, -1)),
            ]),
            clearRow('rowArea'),
            clearRow('rowCover'),
            fallback.set(i32.gtS(rowCount.get, i32.const(MAX_EXACT_EDGES))),
            ifThen(i32.eqz(fallback.get), [
              ifThen(i32.gtS(eventCount.get, i32.const(1)), [call('sortEvents', [eventCount.get])]),
              bands.set(i32.const(1)),
              countUp(index, i32.const(1), eventCount.get, () => [
                ifThen(
                  f64.ne(
                    arrays.eventY.get(index.get),
                    arrays.eventY.get(i32.sub(index.get, i32.const(1))),
                  ),
                  [increment(bands)],
                ),
              ]),
              fallback.set(i32.gtS(i32.mul(rowCount.get, bands.get), i32.const(MAX_ROW_WORK))),
            ]),
            ifThen(
              fallback.get,
              [call('sampleRow', [rowCount.get, eventCount.get, top.get])],
              [
                eventIndex.set(i32.const(0)),
                bandY.set(top.get),
                whileTrue(f64.lt(bandY.get, below.get), () => [
                  nextY.set(below.get),
                  ifThen(i32.ltS(eventIndex.get, eventCount.get), [
                    candidate.set(arrays.eventY.get(eventIndex.get)),
                    ifThen(f64.lt(candidate.get, nextY.get), [nextY.set(candidate.get)]),
                  ]),
                  ifThen(
                    i32.and(f64.gt(nextY.get, bandY.get), i32.gtS(sweepCount.get, i32.const(0))),
                    [call('processBand', [sweepCount.get, bandY.get, nextY.get, top.get])],
                  ),
                  bandY.set(nextY.get),
                  whileTrue(i32.ltS(eventIndex.get, eventCount.get), (exit) => [
                    brIf(exit, i32.eqz(f64.le(arrays.eventY.get(eventIndex.get), bandY.get))),
                    edge.set(arrays.eventEdge.get(eventIndex.get)),
                    ifThen(i32.gtS(arrays.eventKind.get(eventIndex.get), i32.const(0)), activate, [
                      position.set(arrays.rowPos.get(edge.get)),
                      last.set(i32.sub(sweepCount.get, i32.const(1))),
                      ifThen(i32.ltS(position.get, sweepCount.get), [
                        ifThen(i32.ne(position.get, last.get), [
                          moved.set(arrays.sweepActive.get(last.get)),
                          arrays.sweepActive.set(position.get, moved.get),
                          arrays.rowPos.set(moved.get, position.get),
                        ]),
                        sweepCount.set(i32.sub(sweepCount.get, i32.const(1))),
                      ]),
                    ]),
                    increment(eventIndex),
                  ]),
                ]),
              ],
            ),
            ret(row.get),
          ]),
        ]),
      ]),
      i32.const(-1),
    ];
  },
});

export const rowFunctions: readonly FunctionDefinition[] = [configure, begin, nextRow];
