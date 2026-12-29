import type {
  BlendMode as ContentBlendMode,
  DrawTarget,
  SoftMaskHandle,
  TransparencyGroupRequest,
} from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { BlendMode as RasterBlendMode } from '../raster/blend.ts';
import { type ClipBudget, createClipBudget } from '../raster/clip-budget.ts';
import type { Clip } from '../raster/clip-region.ts';
import type { KnockoutBackdrop, PaintOptions, RasterSoftMask } from '../raster/composite.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import type { BackdropBudget, ObjectBackdrop } from '../raster/object-backdrop.ts';
import { RasterError } from '../raster/raster-error.ts';
import { type Surface, stripedLike } from '../raster/surface.ts';
import {
  allocateShapeMask,
  allocateTransparencyLayer,
  compositeTransparencyLayer,
  copyTransparencyRegion,
  createTransparencyBudget,
  MAX_TRANSPARENCY_DEPTH,
  releaseTransparencyBytes,
  type TransparencyBudget,
  validateTransparencyLayer,
} from '../raster/transparency.ts';
import { Canvas } from './canvas.ts';
import { translateClip } from './group-clip.ts';
import { createGroupTiles, type GroupTiles } from './group-tile-store.ts';
import { type HiddenBackdrop, revealBackdrop } from './hidden-backdrop.ts';
import { createMaskReservation, type MaskReservation, releaseMasks } from './mask-reservation.ts';
import {
  createObjectScope,
  type ObjectScope,
  objectBackdrop,
  releaseObjectScope,
} from './object-scope.ts';
import { createPaintSourceCache, type PaintSourceCache } from './paint-source.ts';

export type ClipFrame = {
  readonly clip: Clip | undefined;
  readonly ownsClipMask: boolean;
  readonly scope: number;
};

export type FrameGroup = {
  readonly isolated: boolean;
  readonly opacity: number;
  readonly blendMode: RasterBlendMode;
  readonly softMask: SoftMaskHandle | undefined;
  reservedBytes: number;
};

export type Frame = {
  readonly canvas: Canvas | undefined;
  readonly originX: number;
  readonly originY: number;
  clip: Clip | undefined;
  ownsClipMask: boolean;
  readonly clipStack: ClipFrame[];
  readonly knockout: KnockoutBackdrop | undefined;
  shape: Uint8ClampedArray | undefined;
  backdrop: HiddenBackdrop | undefined;
  readonly coverage: Uint8ClampedArray | undefined;
  readonly group: FrameGroup | undefined;
  readonly object: ObjectScope;
  readonly masks: MaskReservation;
};

export type SharedRenderState = {
  readonly clipBudget: ClipBudget;
  readonly transparencyBudget: TransparencyBudget;
  readonly backdropBudget: BackdropBudget;
  readonly reportDegradation: () => void;
  readonly reportCutStroke: () => void;
  readonly masks: WeakMap<SoftMaskHandle, RasterSoftMask>;
  readonly paintSources: PaintSourceCache;
  readonly groupTiles: GroupTiles;
  readonly charge: WorkCharge;
  readonly onPaintFailure: (() => void) | undefined;
  paints: number;
  degradations: number;
};

export type TargetState = {
  readonly target: DrawTarget;
  readonly frames: Frame[];
};

const LAYER_PIXEL_WORK = 4;

const CUT_STROKE_MESSAGE =
  'Un trazo supera el tope de 2000000 segmentos; se dibuja solo su principio';
const DEGRADATION_MESSAGE =
  'Sin memoria para componer objetos con transparencia como uno solo: se pintan por separado';

export function createSharedRenderState(
  charge: WorkCharge,
  backdropBudget: BackdropBudget,
  report: (message: string) => void,
  onPaintFailure?: () => void,
): SharedRenderState {
  let reported = false;
  let strokeReported = false;
  const state: SharedRenderState = {
    paints: 0,
    degradations: 0,
    clipBudget: createClipBudget(charge),
    transparencyBudget: createTransparencyBudget(),
    backdropBudget,
    reportCutStroke() {
      state.degradations += 1;
      if (strokeReported) return;
      strokeReported = true;
      report(CUT_STROKE_MESSAGE);
    },
    reportDegradation() {
      state.degradations += 1;
      if (reported) return;
      reported = true;
      report(DEGRADATION_MESSAGE);
    },
    masks: new WeakMap(),
    paintSources: createPaintSourceCache(),
    groupTiles: createGroupTiles(),
    charge,
    onPaintFailure,
  };
  return state;
}

export function createRootFrame(surface: Surface, originX: number, originY: number): Frame {
  return {
    canvas: new Canvas(surface),
    originX,
    originY,
    clip: undefined,
    ownsClipMask: false,
    clipStack: [],
    knockout: undefined,
    shape: undefined,
    backdrop: undefined,
    coverage: undefined,
    group: undefined,
    object: createObjectScope(),
    masks: createMaskReservation(),
  };
}

export function currentFrame(frames: Frame[]): Frame {
  const frame = frames[frames.length - 1];
  if (frame === undefined) throw new PdfError('No hay una capa de dibujo activa');
  return frame;
}

export function resolvePaintOptions(
  state: SharedRenderState,
  frame: Frame,
  alpha: number,
  blendMode: ContentBlendMode,
  softMask: SoftMaskHandle | undefined,
): PaintOptions | undefined {
  const opacity = clampUnit(alpha);
  const mask = resolveSoftMask(state, softMask, frame);
  const object = frameBackdrop(state, frame);
  if (blendMode !== 'normal' || object !== undefined) showBackdrop(state, frame);
  const knockout = frame.knockout;
  const shape = frame.shape;
  const coverageMask = frame.coverage;
  if (
    object === undefined &&
    opacity >= 1 &&
    blendMode === 'normal' &&
    mask === undefined &&
    knockout === undefined &&
    shape === undefined &&
    coverageMask === undefined
  ) {
    return undefined;
  }
  const base = {
    opacity,
    blendMode,
    softMask: mask,
    knockout,
    ...(object === undefined ? {} : { object }),
  };
  if (shape !== undefined && coverageMask !== undefined) {
    return { ...base, shape, coverageMask };
  }
  if (shape !== undefined) return { ...base, shape };
  if (coverageMask !== undefined) return { ...base, coverageMask };
  return base;
}

export function beginTransparencyGroup(
  frames: Frame[],
  state: SharedRenderState,
  request: TransparencyGroupRequest,
): void {
  const parent = currentFrame(frames);
  if (frames.length - 1 >= MAX_TRANSPARENCY_DEPTH) {
    throw new PdfError(
      `La anidación de grupos de transparencia supera el tope de ${MAX_TRANSPARENCY_DEPTH}`,
    );
  }
  const opacity = clampUnit(request.alpha);
  const blendMode = request.blendMode;
  if (parent.canvas === undefined) {
    frames.push(createEmptyGroupFrame(request, opacity, blendMode));
    return;
  }
  const bounds = request.bounds;
  if (
    !Number.isFinite(bounds.left) ||
    !Number.isFinite(bounds.top) ||
    !Number.isFinite(bounds.right) ||
    !Number.isFinite(bounds.bottom)
  ) {
    throw new PdfError('Los límites del grupo de transparencia no son finitos');
  }
  let left = Math.max(parent.originX, Math.floor(bounds.left));
  let top = Math.max(parent.originY, Math.floor(bounds.top));
  let right = Math.min(parent.originX + parent.canvas.extent.width, Math.ceil(bounds.right));
  let bottom = Math.min(parent.originY + parent.canvas.extent.height, Math.ceil(bounds.bottom));
  if (parent.clip !== undefined) {
    left = Math.max(left, parent.clip.left + parent.originX);
    top = Math.max(top, parent.clip.top + parent.originY);
    right = Math.min(right, parent.clip.right + parent.originX);
    bottom = Math.min(bottom, parent.clip.bottom + parent.originY);
  }
  if (right <= left || bottom <= top) {
    frames.push(createEmptyGroupFrame(request, opacity, blendMode));
    return;
  }
  const width = right - left;
  const height = bottom - top;
  let layer: Surface;
  let shape: Uint8ClampedArray | undefined;
  let coverage: Uint8ClampedArray | undefined;
  let knockoutBackdrop: Surface | undefined;
  let knockoutEnabled = false;
  const needsCoverage = parent.knockout !== undefined || parent.coverage !== undefined;
  const hidesBackdrop = !request.isolated && !request.knockout && !needsCoverage;
  if (!request.isolated && !hidesBackdrop) showBackdrop(state, parent);
  const parentBackdrop =
    parent.knockout === undefined ? parent.canvas.surface() : parent.knockout.surface;
  chargeLayerWork(state, width, height);
  const availableBytes = state.transparencyBudget.remainingBytes;
  try {
    validateTransparencyLayer(width, height);
    if (request.isolated || hidesBackdrop) {
      layer = allocateTransparencyLayer(width, height, state.transparencyBudget);
    } else {
      layer =
        parentBackdrop === undefined
          ? allocateTransparencyLayer(width, height, state.transparencyBudget)
          : copyTransparencyRegion(
              parentBackdrop,
              left - parent.originX,
              top - parent.originY,
              width,
              height,
              state.transparencyBudget,
            );
      shape = allocateShapeMask(width, height, state.transparencyBudget);
    }
    if (needsCoverage) {
      coverage = allocateShapeMask(width, height, state.transparencyBudget);
    }
    if (request.knockout) {
      knockoutEnabled = true;
      if (!request.isolated && parentBackdrop !== undefined) {
        knockoutBackdrop = copyTransparencyRegion(
          parentBackdrop,
          left - parent.originX,
          top - parent.originY,
          width,
          height,
          state.transparencyBudget,
        );
      }
    }
  } catch (error) {
    state.transparencyBudget.remainingBytes = availableBytes;
    throw rasterFailure(error, 'No se pudo crear el grupo de transparencia');
  }
  const clip = translateClip(parent.clip, {
    offsetX: left - parent.originX,
    offsetY: top - parent.originY,
    width,
    height,
  });
  frames.push({
    canvas: new Canvas(stripedLike(parent.canvas.extent, layer, top - parent.originY), shape),
    originX: left,
    originY: top,
    clip,
    ownsClipMask: false,
    clipStack: [],
    knockout: knockoutEnabled ? { surface: knockoutBackdrop } : undefined,
    shape,
    backdrop: hidesBackdrop
      ? { parent, left: left - parent.originX, top: top - parent.originY }
      : undefined,
    coverage,
    object: createObjectScope(),
    masks: createMaskReservation(),
    group: {
      isolated: request.isolated,
      opacity,
      blendMode,
      softMask: request.softMask,
      reservedBytes: availableBytes - state.transparencyBudget.remainingBytes,
    },
  });
}

export function endTransparencyGroup(frames: Frame[], state: SharedRenderState): void {
  if (frames.length <= 1) return;
  const child = frames.pop();
  const parent = frames[frames.length - 1];
  if (child === undefined || parent === undefined) return;
  releaseObjectScope(child.object, state.backdropBudget);
  releaseMasks(child.masks, state.transparencyBudget);
  if (child.canvas === undefined || parent.canvas === undefined || child.group === undefined) {
    return;
  }
  const group = child.group;
  const mask = resolveSoftMask(state, group.softMask, parent);
  const destinationLeft = child.originX - parent.originX;
  const destinationTop = child.originY - parent.originY;
  try {
    if (group.blendMode !== 'normal') showBackdrop(state, parent);
    compositeTransparencyLayer(
      parent.canvas.surface(),
      destinationLeft,
      destinationTop,
      child.canvas.surface(),
      {
        isolated: group.isolated || child.backdrop !== undefined,
        opacity: group.opacity,
        blendMode: group.blendMode,
        softMask: mask,
        knockout: parent.knockout,
        sourceShape: child.shape,
        destinationShape: parent.shape,
        sourceCoverage: child.coverage,
        destinationCoverage: parent.coverage,
      },
      state.transparencyBudget,
    );
  } catch (error) {
    throw rasterFailure(error, 'No se pudo componer el grupo de transparencia');
  } finally {
    child.canvas.release(state.clipBudget);
    releaseTransparencyBytes(state.transparencyBudget, group.reservedBytes);
  }
}

export function chargeLayerWork(state: SharedRenderState, width: number, height: number): void {
  state.charge(width * height * LAYER_PIXEL_WORK);
}

export function translateMatrix(matrix: Matrix, originX: number, originY: number): Matrix {
  if (originX === 0 && originY === 0) return matrix;
  return {
    a: matrix.a,
    b: matrix.b,
    c: matrix.c,
    d: matrix.d,
    e: matrix.e - originX,
    f: matrix.f - originY,
  };
}

export function clampUnit(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}

export function rasterFailure(error: unknown, context: string): unknown {
  if (error instanceof RasterError) {
    return new PdfError(`${context}: ${error.message}`, undefined, { cause: error });
  }
  return error;
}

function createEmptyGroupFrame(
  request: TransparencyGroupRequest,
  opacity: number,
  blendMode: ContentBlendMode,
): Frame {
  return {
    canvas: undefined,
    originX: 0,
    originY: 0,
    clip: undefined,
    ownsClipMask: false,
    clipStack: [],
    knockout: undefined,
    shape: undefined,
    backdrop: undefined,
    coverage: undefined,
    object: createObjectScope(),
    masks: createMaskReservation(),
    group: {
      isolated: request.isolated,
      opacity,
      blendMode,
      softMask: request.softMask,
      reservedBytes: 0,
    },
  };
}

export function showBackdrop(state: SharedRenderState, frame: Frame): void {
  if (frame.backdrop === undefined) return;
  try {
    revealBackdrop(frame, state.transparencyBudget);
  } catch (error) {
    throw rasterFailure(error, 'No se pudo recuperar el fondo del grupo de transparencia');
  }
}

function frameBackdrop(state: SharedRenderState, frame: Frame): ObjectBackdrop | undefined {
  const extent = frame.canvas?.extent;
  if (extent === undefined) return undefined;
  const backdrop = objectBackdrop(frame.object, extent.width, extent.height, state.backdropBudget);
  if (backdrop !== 'unavailable') return backdrop;
  state.reportDegradation();
  return undefined;
}

const ZERO_MASK: RasterSoftMask = {
  left: 0,
  top: 0,
  width: 0,
  height: 0,
  values: new Float32Array(0),
};

export function resolveSoftMask(
  state: SharedRenderState,
  handle: SoftMaskHandle | undefined,
  frame: Frame,
): RasterSoftMask | undefined {
  if (handle === undefined) return undefined;
  const mask = state.masks.get(handle) ?? ZERO_MASK;
  if (frame.originX === 0 && frame.originY === 0) return mask;
  return { ...mask, left: mask.left - frame.originX, top: mask.top - frame.originY };
}
