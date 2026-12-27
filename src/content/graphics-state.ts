import { type ActiveColorSpace, BLACK_COLOR, DEVICE_GRAY } from './color-space.ts';
import type { Matrix } from './matrix.ts';
import type { SelectedPattern } from './pattern.ts';
import type {
  BlendMode,
  Color,
  PaintState,
  SoftMaskHandle,
  StrokeStyle,
  TransferTable,
  CellOpacity,
} from './draw-target.ts';
import { createTextStateFields, type TextStateFields } from './text-state.ts';

export const MAX_GRAPHICS_STATE_DEPTH = 256;

const DEFAULT_LINE_WIDTH = 1;
const DEFAULT_MITER_LIMIT = 10;

export type LineCap = StrokeStyle['cap'];
export type LineJoin = StrokeStyle['join'];

export type GraphicsState = {
  ctm: Matrix;
  defaultMatrix: Matrix;
  lineWidth: number;
  lineCap: LineCap;
  lineJoin: LineJoin;
  miterLimit: number;
  dashLengths: readonly number[];
  dashPhase: number;
  fillSpace: ActiveColorSpace;
  fillColor: Color;
  fillPattern: SelectedPattern | undefined;
  strokeSpace: ActiveColorSpace;
  strokeColor: Color;
  strokePattern: SelectedPattern | undefined;
  fillAlpha: number;
  strokeAlpha: number;
  blendMode: BlendMode;
  softMask: SoftMaskHandle | undefined;
  transfer: TransferTable | undefined;
  transferBlocked: boolean;
  cell: CellOpacity | undefined;
} & TextStateFields;

export type GraphicsStateStack = {
  readonly saved: GraphicsState[];
  overflow: number;
};

export type RestoreResult =
  | { readonly kind: 'restored'; readonly state: GraphicsState }
  | { readonly kind: 'overflow' }
  | { readonly kind: 'empty' };

export function createGraphicsState(initialMatrix: Matrix): GraphicsState {
  return {
    ctm: initialMatrix,
    defaultMatrix: initialMatrix,
    lineWidth: DEFAULT_LINE_WIDTH,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: DEFAULT_MITER_LIMIT,
    dashLengths: [],
    dashPhase: 0,
    fillSpace: DEVICE_GRAY,
    fillColor: BLACK_COLOR,
    fillPattern: undefined,
    strokeSpace: DEVICE_GRAY,
    strokeColor: BLACK_COLOR,
    strokePattern: undefined,
    fillAlpha: 1,
    strokeAlpha: 1,
    blendMode: 'normal',
    softMask: undefined,
    transfer: undefined,
    transferBlocked: false,
    cell: undefined,
    ...createTextStateFields(),
  };
}

export function createGraphicsStateStack(): GraphicsStateStack {
  return { saved: [], overflow: 0 };
}

export function saveGraphicsState(stack: GraphicsStateStack, state: GraphicsState): boolean {
  if (stack.saved.length >= MAX_GRAPHICS_STATE_DEPTH) {
    stack.overflow += 1;
    return false;
  }
  stack.saved.push({ ...state });
  return true;
}

export function restoreGraphicsState(stack: GraphicsStateStack): RestoreResult {
  if (stack.overflow > 0) {
    stack.overflow -= 1;
    return { kind: 'overflow' };
  }
  const state = stack.saved.pop();
  if (state === undefined) return { kind: 'empty' };
  return { kind: 'restored', state };
}

export function strokeStyleFromState(state: GraphicsState): StrokeStyle {
  return {
    width: state.lineWidth,
    cap: state.lineCap,
    join: state.lineJoin,
    miterLimit: state.miterLimit,
    dash: { lengths: state.dashLengths, phase: state.dashPhase },
  };
}

export function fillPaintFromState(state: GraphicsState): PaintState | undefined {
  if (state.fillAlpha === 1 && state.blendMode === 'normal' && state.softMask === undefined) {
    return undefined;
  }
  return {
    alpha: state.fillAlpha,
    blendMode: state.blendMode,
    softMask: state.softMask,
  };
}

export function strokePaintFromState(state: GraphicsState): PaintState | undefined {
  if (state.strokeAlpha === 1 && state.blendMode === 'normal' && state.softMask === undefined) {
    return undefined;
  }
  return {
    alpha: state.strokeAlpha,
    blendMode: state.blendMode,
    softMask: state.softMask,
  };
}
