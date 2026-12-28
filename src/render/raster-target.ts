import type { DrawTarget } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { BudgetExhaustedError } from '../cos/budget.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { intersectPathClip } from '../raster/clip.ts';
import { createBackdropBudget } from '../raster/object-backdrop.ts';
import { emptyClip, isEmptyClip } from '../raster/clip-region.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import { fillPath as fillRasterPath } from '../raster/fill.ts';
import { fillPathWithSource } from '../raster/fill-source.ts';
import { transformPath } from '../raster/path.ts';
import { RasterError } from '../raster/raster-error.ts';
import { fillSpeck } from '../raster/speck.ts';
import { strokePath as strokeRasterPath } from '../raster/stroke.ts';
import type { Surface } from '../raster/surface.ts';
import { strokeThin } from '../raster/thin-stroke.ts';
import { fillTiny, strokeTiny } from '../raster/tiny.ts';
import { pixelSourceFor, type TilePainter } from './frame-paint.ts';
import { beginObject, endObject, releaseObjectScope, suspendObject } from './object-scope.ts';
import { paintBounds, pathRegion } from './paint-region.ts';
import { PATH_VERB_WORK, showGlyphRun } from './raster-glyphs.ts';
import { countPaint } from './dense-page.ts';
import { leadingPath } from '../raster/path.ts';
import { drawFrameImage } from './raster-images.ts';
import { paintFrameShading } from './raster-shading.ts';
import {
  beginTransparencyGroup,
  createRootFrame,
  createSharedRenderState,
  currentFrame,
  endTransparencyGroup,
  rasterFailure,
  resolvePaintOptions,
  type SharedRenderState,
  type TargetState,
  translateMatrix,
} from './raster-transparency.ts';
import { createSoftMask } from './soft-mask-layer.ts';

const MAX_STROKE_VERBS = 2_000_000;
const CLIP_WORK = 256;
const NO_CHARGE: WorkCharge = () => {};
const NO_REPORT: (message: string) => void = () => {};

export function createRasterTarget(
  surface: Surface,
  charge = NO_CHARGE,
  report = NO_REPORT,
  backdropBytes?: number,
  onPaintFailure?: () => void,
): DrawTarget {
  const budget =
    backdropBytes === undefined
      ? createBackdropBudget(surface.width, surface.height)
      : { remainingBytes: backdropBytes };
  const state = createSharedRenderState(charge, budget, report, onPaintFailure);
  return createTargetState(surface, 0, 0, state).target;
}

function createTargetState(
  surface: Surface,
  originX: number,
  originY: number,
  state: SharedRenderState,
): TargetState {
  const frames = [createRootFrame(surface, originX, originY)];
  const target = createTarget(frames, state);
  const onFailure = state.onPaintFailure;
  return { target: onFailure === undefined ? target : watched(target, onFailure), frames };
}

function watched(target: DrawTarget, onFailure: () => void): DrawTarget {
  function watch<Args extends unknown[]>(paint: (...args: Args) => void): (...args: Args) => void {
    return (...args) => {
      try {
        paint(...args);
      } catch (error) {
        if (!(error instanceof BudgetExhaustedError)) onFailure();
        throw error;
      }
    };
  }
  return {
    ...target,
    fillPath: watch(target.fillPath),
    strokePath: watch(target.strokePath),
    showGlyphs: watch(target.showGlyphs),
    drawImage: watch(target.drawImage),
    ...(target.paintShading === undefined ? {} : { paintShading: watch(target.paintShading) }),
  };
}

function createTarget(frames: TargetState['frames'], state: SharedRenderState): DrawTarget {
  const paintTile: TilePainter = (tile, paint) => {
    const tileState = createTargetState(tile, 0, 0, state);
    try {
      paint(tileState.target);
    } finally {
      releaseTarget(tileState, state);
    }
  };
  const createMaskState = (mask: Surface, originX: number, originY: number) =>
    createTargetState(mask, originX, originY, state);
  return {
    fillPath(path, rule, matrix, color, paint, source) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      state.charge(path.verbs.length * PATH_VERB_WORK);
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      const options = resolvePaintOptions(
        state,
        frame,
        paint?.alpha ?? 1,
        paint?.blendMode ?? 'normal',
        paint?.softMask,
      );
      try {
        if (
          countPaint(state) &&
          source === undefined &&
          (fillTiny(frame.surface, path, localMatrix, color, frame.clip, options) ||
            (rule === 'nonzero' &&
              fillSpeck(frame.surface, path, localMatrix, color, frame.clip, options)))
        ) {
          return;
        }
        const devicePath = transformPath(path, localMatrix);
        if (source !== undefined) {
          const pixelSource = pixelSourceFor(state, source, frame, paintTile, () =>
            pathRegion(paintBounds(frame.surface, frame.clip), devicePath.points),
          );
          fillPathWithSource(
            frame.surface,
            devicePath,
            rule,
            pixelSource,
            frame.clip,
            options,
            state.charge,
          );
          return;
        }
        fillRasterPath(frame.surface, devicePath, rule, color, frame.clip, options, state.charge);
      } catch (error) {
        throw rasterFailure(error, 'No se pudo rellenar el trazado');
      }
    },
    strokePath(path, style, matrix, color, paint, source) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      state.charge(path.verbs.length * PATH_VERB_WORK);
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      const options = resolvePaintOptions(
        state,
        frame,
        paint?.alpha ?? 1,
        paint?.blendMode ?? 'normal',
        paint?.softMask,
      );
      try {
        const dense = countPaint(state);
        if (
          source === undefined &&
          ((dense &&
            strokeTiny(frame.surface, path, style, localMatrix, color, frame.clip, options)) ||
            strokeThin(
              frame.surface,
              path,
              style,
              localMatrix,
              color,
              frame.clip,
              options,
              state.charge,
            ))
        ) {
          return;
        }
        const pixelSource =
          source === undefined ? undefined : pixelSourceFor(state, source, frame, paintTile);
        const cut = path.verbs.length > MAX_STROKE_VERBS;
        if (cut) state.reportCutStroke();
        strokeRasterPath(
          frame.surface,
          cut ? leadingPath(path, MAX_STROKE_VERBS) : path,
          style,
          localMatrix,
          color,
          frame.clip,
          options,
          pixelSource,
          state.charge,
        );
      } catch (error) {
        throw rasterFailure(error, 'No se pudo trazar el contorno');
      }
    },
    showGlyphs(run) {
      showGlyphRun(state, currentFrame(frames), paintTile, run);
    },
    drawImage(image, matrix, paint, stencil) {
      drawFrameImage(state, currentFrame(frames), paintTile, image, matrix, paint, stencil);
    },
    paintShading(source, paint) {
      paintFrameShading(state, currentFrame(frames), source, paint);
    },
    clipPath(path, rule, matrix) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined) return;
      state.charge(CLIP_WORK);
      if (isEmptyClip(frame.clip)) return;
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      try {
        const devicePath = isIdentityMatrix(localMatrix) ? path : transformPath(path, localMatrix);
        frame.clip = intersectPathClip(
          frame.surface,
          frame.clip,
          devicePath,
          rule,
          state.clipBudget,
        );
      } catch (error) {
        if (error instanceof RasterError) {
          frame.clip = emptyClip();
          throw new PdfError(`No se pudo aplicar el recorte: ${error.message}`, undefined, {
            cause: error,
          });
        }
        throw error;
      }
    },
    saveClip() {
      const frame = currentFrame(frames);
      frame.clipStack.push({
        clip: frame.clip,
        remainingMaskBytes: state.clipBudget.remainingMaskBytes,
      });
    },
    restoreClip() {
      const frame = currentFrame(frames);
      const saved = frame.clipStack.pop();
      if (saved === undefined) return;
      frame.clip = saved.clip;
      state.clipBudget.remainingMaskBytes = saved.remainingMaskBytes;
    },
    beginObject() {
      beginObject(currentFrame(frames).object);
    },
    endObject() {
      endObject(currentFrame(frames).object);
    },
    suspendObject() {
      return suspendObject(currentFrame(frames).object);
    },
    beginTransparencyGroup(request) {
      beginTransparencyGroup(frames, state, request);
    },
    endTransparencyGroup() {
      endTransparencyGroup(frames, state);
    },
    setSoftMask(paintMask, options) {
      return createSoftMask(frames, state, createMaskState, paintMask, options);
    },
  };
}

function releaseTarget({ frames }: TargetState, state: SharedRenderState): void {
  for (const frame of frames) releaseObjectScope(frame.object, state.backdropBudget);
}

function isIdentityMatrix(matrix: Matrix): boolean {
  return (
    matrix.a === 1 &&
    matrix.b === 0 &&
    matrix.c === 0 &&
    matrix.d === 1 &&
    matrix.e === 0 &&
    matrix.f === 0
  );
}
