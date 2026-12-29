import type { DrawTarget } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { BudgetExhaustedError } from '../cos/budget.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { intersectPathClip } from '../raster/clip.ts';
import { closeClipScope, openClipScope } from '../raster/clip-budget.ts';
import { floodsClip } from '../raster/clip-flood.ts';
import { emptyClip, isEmptyClip } from '../raster/clip-region.ts';
import { isPlainPaint } from '../raster/composite.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import { fillPath as fillRasterPath } from '../raster/fill.ts';
import { fillPathWithSource } from '../raster/fill-source.ts';
import { createBackdropBudget } from '../raster/object-backdrop.ts';
import { leadingPath, transformPath } from '../raster/path.ts';
import { RasterError } from '../raster/raster-error.ts';
import { fillSpeck } from '../raster/speck.ts';
import { strokePath as strokeRasterPath } from '../raster/stroke.ts';
import type { Surface } from '../raster/surface.ts';
import { strokeThin } from '../raster/thin-stroke.ts';
import { fillTiny, strokeTiny } from '../raster/tiny.ts';
import { countPaint } from './dense-page.ts';
import { type DetachedPainter, pixelSourceFor, type TilePainter } from './frame-paint.ts';
import { drawRepeatedGroup } from './group-tiles.ts';
import { releaseMasks, restoreMasks, saveMasks } from './mask-reservation.ts';
import { beginObject, endObject, releaseObjectScope, suspendObject } from './object-scope.ts';
import { paintBounds, pathRegion } from './paint-region.ts';
import { PATH_VERB_WORK, showGlyphRun } from './raster-glyphs.ts';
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

export type RasterTarget = DrawTarget & { readonly finish: () => Surface };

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
): RasterTarget {
  const budget =
    backdropBytes === undefined
      ? createBackdropBudget(surface.width, surface.height)
      : { remainingBytes: backdropBytes };
  const state = createSharedRenderState(charge, budget, report, onPaintFailure);
  const { target, frames } = createTargetState(surface, 0, 0, state);
  const root = currentFrame(frames);
  return Object.assign(target, { finish: () => root.canvas?.surface() ?? surface });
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

function keepingMaskBytes<Value>(state: SharedRenderState, draw: () => Value): Value {
  const scope = openClipScope(state.clipBudget);
  try {
    return draw();
  } finally {
    closeClipScope(state.clipBudget, scope);
  }
}

function createTarget(frames: TargetState['frames'], state: SharedRenderState): DrawTarget {
  const paintDetached: DetachedPainter = (surface, originX, originY, paint) => {
    const detached = createTargetState(surface, originX, originY, state);
    const root = currentFrame(detached.frames);
    try {
      paint(detached.target);
      return { surface: root.canvas?.surface() ?? surface, clip: root.clip };
    } finally {
      releaseTarget(detached, state);
    }
  };
  const paintTile: TilePainter = (tile, paint) => {
    keepingMaskBytes(state, () => paintDetached(tile, 0, 0, paint));
  };
  return {
    fillPath(path, rule, matrix, color, paint, source) {
      const frame = currentFrame(frames);
      const { canvas } = frame;
      if (canvas === undefined || isEmptyClip(frame.clip)) return;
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
          (fillTiny(canvas.surface(state.charge), path, localMatrix, color, frame.clip, options) ||
            (rule === 'nonzero' &&
              fillSpeck(
                canvas.surface(state.charge),
                path,
                localMatrix,
                color,
                frame.clip,
                options,
              )))
        ) {
          return;
        }
        const devicePath = transformPath(path, localMatrix);
        if (
          source === undefined &&
          isPlainPaint(options) &&
          floodsClip(devicePath, frame.clip) &&
          canvas.flood(frame.clip, color, state.clipBudget, state.charge)
        ) {
          return;
        }
        const surface = canvas.surface(state.charge);
        if (source !== undefined) {
          const pixelSource = pixelSourceFor(state, source, frame, paintTile, () =>
            pathRegion(paintBounds(canvas.extent, frame.clip), devicePath.points),
          );
          fillPathWithSource(
            surface,
            devicePath,
            rule,
            pixelSource,
            frame.clip,
            options,
            state.charge,
          );
          return;
        }
        fillRasterPath(surface, devicePath, rule, color, frame.clip, options, state.charge);
      } catch (error) {
        throw rasterFailure(error, 'No se pudo rellenar el trazado');
      }
    },
    strokePath(path, style, matrix, color, paint, source) {
      const frame = currentFrame(frames);
      const { canvas } = frame;
      if (canvas === undefined || isEmptyClip(frame.clip)) return;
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
            strokeTiny(
              canvas.surface(state.charge),
              path,
              style,
              localMatrix,
              color,
              frame.clip,
              options,
            )) ||
            strokeThin(
              canvas.surface(state.charge),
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
          canvas.surface(state.charge),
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
      const frame = currentFrame(frames);
      drawFrameImage(state, frame, paintTile, image, matrix, paint, stencil);
    },
    paintShading(source, paint) {
      paintFrameShading(state, currentFrame(frames), source, paint);
    },
    clipPath(path, rule, matrix) {
      const frame = currentFrame(frames);
      if (frame.canvas === undefined) return;
      state.charge(CLIP_WORK);
      if (isEmptyClip(frame.clip)) return;
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      try {
        const devicePath = isIdentityMatrix(localMatrix) ? path : transformPath(path, localMatrix);
        const { clip, owned } = intersectPathClip(
          frame.canvas.extent,
          frame.clip,
          devicePath,
          rule,
          state.clipBudget,
          frame.ownsClipMask,
        );
        frame.ownsClipMask = owned;
        frame.clip = clip;
      } catch (error) {
        frame.clip = emptyClip();
        frame.ownsClipMask = false;
        if (error instanceof RasterError) {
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
        ownsClipMask: frame.ownsClipMask,
        scope: openClipScope(state.clipBudget),
      });
      frame.ownsClipMask = false;
      saveMasks(frame.masks);
    },
    restoreClip() {
      const frame = currentFrame(frames);
      const saved = frame.clipStack.pop();
      if (saved === undefined) return;
      frame.clip = saved.clip;
      frame.ownsClipMask = saved.ownsClipMask;
      closeClipScope(state.clipBudget, saved.scope);
      restoreMasks(frame.masks, state.transparencyBudget);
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
    drawRepeatedGroup(group, paint) {
      return keepingMaskBytes(state, () =>
        drawRepeatedGroup(state, currentFrame(frames), paintDetached, group, paint),
      );
    },
    setSoftMask(paintMask, options) {
      return keepingMaskBytes(state, () =>
        createSoftMask(frames, state, paintDetached, paintMask, options),
      );
    },
  };
}

function releaseTarget({ frames }: TargetState, state: SharedRenderState): void {
  for (const frame of frames) {
    frame.canvas?.release(state.clipBudget);
    releaseObjectScope(frame.object, state.backdropBudget);
    releaseMasks(frame.masks, state.transparencyBudget);
  }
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
