import type { FillRule } from './draw-target.ts';
import type { Matrix } from './matrix.ts';
import {
  appendClose,
  appendCubic,
  appendLine,
  appendMove,
  buildPath,
  createPathBuilder,
  lastPathVerb,
  type Path,
  type PathBuilder,
  PathVerb,
  replaceLastMove,
  resetPathBuilder,
} from './path.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const MAX_PATH_SEGMENTS = 1 << 23;
export const MAX_PATH_COORDINATES = 1 << 25;

const RECTANGLE_VERBS = 5;
const RECTANGLE_REPLACEMENT_VERBS = 4;
const RECTANGLE_COORDINATES = 8;

export type PathState = {
  readonly builder: PathBuilder;
  readonly recorder: ProblemRecorder;
  currentX: number;
  currentY: number;
  startX: number;
  startY: number;
  hasCurrentPoint: boolean;
  limitReported: boolean;
  pendingClip: FillRule | undefined;
};

export function createPathState(recorder: ProblemRecorder): PathState {
  return {
    builder: createPathBuilder(),
    recorder,
    currentX: 0,
    currentY: 0,
    startX: 0,
    startY: 0,
    hasCurrentPoint: false,
    limitReported: false,
    pendingClip: undefined,
  };
}

export function setPendingClip(state: PathState, rule: FillRule): void {
  state.pendingClip = rule;
}

export function moveTo(state: PathState, x: number, y: number): void {
  if (lastPathVerb(state.builder) === PathVerb.move) {
    replaceLastMove(state.builder, x, y);
    setCurrent(state, x, y);
    return;
  }
  if (!canAppend(state, 1, 2)) return;
  appendMove(state.builder, x, y);
  setCurrent(state, x, y);
}

export function lineTo(state: PathState, x: number, y: number): void {
  if (!state.hasCurrentPoint) {
    addProblem(state.recorder, 'Operador l sin punto actual');
    return;
  }
  if (!canAppend(state, 1, 2)) return;
  appendLine(state.builder, x, y);
  state.currentX = x;
  state.currentY = y;
}

export function cubicTo(
  state: PathState,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): void {
  if (!state.hasCurrentPoint) {
    addProblem(state.recorder, 'Operador c sin punto actual');
    return;
  }
  if (!canAppend(state, 1, 6)) return;
  appendCubic(state.builder, x1, y1, x2, y2, x3, y3);
  state.currentX = x3;
  state.currentY = y3;
}

export function cubicToV(state: PathState, x2: number, y2: number, x3: number, y3: number): void {
  if (!state.hasCurrentPoint) {
    addProblem(state.recorder, 'Operador v sin punto actual');
    return;
  }
  if (!canAppend(state, 1, 6)) return;
  appendCubic(state.builder, state.currentX, state.currentY, x2, y2, x3, y3);
  state.currentX = x3;
  state.currentY = y3;
}

export function cubicToY(state: PathState, x1: number, y1: number, x3: number, y3: number): void {
  if (!state.hasCurrentPoint) {
    addProblem(state.recorder, 'Operador y sin punto actual');
    return;
  }
  if (!canAppend(state, 1, 6)) return;
  appendCubic(state.builder, x1, y1, x3, y3, x3, y3);
  state.currentX = x3;
  state.currentY = y3;
}

export function closeSubpath(state: PathState): void {
  if (!state.hasCurrentPoint) return;
  if (lastPathVerb(state.builder) === PathVerb.close) return;
  if (!canAppend(state, 1, 0)) return;
  appendClose(state.builder);
  state.currentX = state.startX;
  state.currentY = state.startY;
}

export function addRectangle(
  state: PathState,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const replacingMove = lastPathVerb(state.builder) === PathVerb.move;
  const verbs = replacingMove ? RECTANGLE_REPLACEMENT_VERBS : RECTANGLE_VERBS;
  const coordinates = replacingMove ? RECTANGLE_COORDINATES - 2 : RECTANGLE_COORDINATES;
  if (!canAppend(state, verbs, coordinates)) return;
  if (replacingMove) replaceLastMove(state.builder, x, y);
  else appendMove(state.builder, x, y);
  appendLine(state.builder, x + width, y);
  appendLine(state.builder, x + width, y + height);
  appendLine(state.builder, x, y + height);
  appendClose(state.builder);
  setCurrent(state, x, y);
}

export function transformPath(state: PathState, matrix: Matrix): void {
  if (!state.hasCurrentPoint) return;
  const points = state.builder.points;
  for (let index = 0; index < state.builder.pointCount; index += 2) {
    const x = points[index] ?? 0;
    const y = points[index + 1] ?? 0;
    points[index] = matrix.a * x + matrix.c * y + matrix.e;
    points[index + 1] = matrix.b * x + matrix.d * y + matrix.f;
  }
  const currentX = matrix.a * state.currentX + matrix.c * state.currentY + matrix.e;
  const currentY = matrix.b * state.currentX + matrix.d * state.currentY + matrix.f;
  const startX = matrix.a * state.startX + matrix.c * state.startY + matrix.e;
  const startY = matrix.b * state.startX + matrix.d * state.startY + matrix.f;
  state.currentX = currentX;
  state.currentY = currentY;
  state.startX = startX;
  state.startY = startY;
}

export function takePath(state: PathState): Path | undefined {
  if (state.builder.verbCount === 0) {
    clearPath(state);
    return undefined;
  }
  const path = buildPath(state.builder);
  clearPath(state);
  return path;
}

export function discardPath(state: PathState): void {
  clearPath(state);
}

function clearPath(state: PathState): void {
  resetPathBuilder(state.builder);
  state.currentX = 0;
  state.currentY = 0;
  state.startX = 0;
  state.startY = 0;
  state.hasCurrentPoint = false;
  state.limitReported = false;
  state.pendingClip = undefined;
}

function setCurrent(state: PathState, x: number, y: number): void {
  state.currentX = x;
  state.currentY = y;
  state.startX = x;
  state.startY = y;
  state.hasCurrentPoint = true;
}

function canAppend(state: PathState, verbs: number, coordinates: number): boolean {
  const { verbCount, pointCount } = state.builder;
  if (verbCount + verbs <= MAX_PATH_SEGMENTS && pointCount + coordinates <= MAX_PATH_COORDINATES)
    return true;
  if (!state.limitReported) {
    addProblem(state.recorder, `El path supera el tope de ${MAX_PATH_SEGMENTS} segmentos`);
    state.limitReported = true;
  }
  return false;
}
