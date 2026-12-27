import type {
  Color,
  DrawTarget,
  PaintSource,
  SoftMaskHandle,
  SoftMaskOptions,
} from '../content/draw-target.ts';
import { type Matrix, multiply } from '../content/matrix.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import { MAX_CLIP_OPERATIONS, intersectPathClip } from '../raster/clip.ts';
import { type Clip, clipCoverageAt, emptyClip, isEmptyClip } from '../raster/clip-region.ts';
import { drawImage as drawRasterImage } from '../raster/draw-image.ts';
import { fillPath as fillRasterPath } from '../raster/fill.ts';
import { fillPathWithSource } from '../raster/fill-source.ts';
import { compositePixel } from '../raster/composite.ts';
import { transformPath } from '../raster/path.ts';
import { RasterError } from '../raster/raster-error.ts';
import { createSurface, createTransparentSurface, type Surface } from '../raster/surface.ts';
import { strokePath as strokeRasterPath } from '../raster/stroke.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import { createPixelSource, createShadingFill, createStencilInk } from './paint-source.ts';
import {
  chargeTransparencyBudget,
  type TransparencyBudget,
  validateTransparencyLayer,
} from '../raster/transparency.ts';
import {
  beginTransparencyGroup,
  clampUnit,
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

const CHANNELS = 4;
const MAX_CHANNEL = 255;
const LUMINANCE_RED = 0.3;
const LUMINANCE_GREEN = 0.59;
const LUMINANCE_BLUE = 0.11;
const FALLBACK_COLOR: Color = { red: 0, green: 0, blue: 0 };

export function createRasterTarget(surface: Surface): DrawTarget {
  return createTargetState(surface, 0, 0, createSharedRenderState()).target;
}

function createTargetState(
  surface: Surface,
  originX: number,
  originY: number,
  state: SharedRenderState,
): TargetState {
  const frames = [createRootFrame(surface, originX, originY)];
  const target = createTarget(frames, state);
  return { target, frames };
}

function createTarget(frames: TargetState['frames'], state: SharedRenderState): DrawTarget {
  return {
    fillPath(path, rule, matrix, color, paint, source) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      const options = resolvePaintOptions(
        state,
        frame,
        paint?.alpha ?? 1,
        paint?.blendMode ?? 'normal',
        paint?.softMask,
      );
      try {
        if (source !== undefined) {
          const pixelSource = pixelSourceFor(state, source, frame.surface, frame);
          fillPathWithSource(
            frame.surface,
            transformPath(path, localMatrix),
            rule,
            pixelSource,
            frame.clip,
            options,
          );
          return;
        }
        fillRasterPath(
          frame.surface,
          transformPath(path, localMatrix),
          rule,
          color,
          frame.clip,
          options,
        );
      } catch (error) {
        throw rasterFailure(error, 'No se pudo rellenar el trazado');
      }
    },
    strokePath(path, style, matrix, color, paint, source) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      const options = resolvePaintOptions(
        state,
        frame,
        paint?.alpha ?? 1,
        paint?.blendMode ?? 'normal',
        paint?.softMask,
      );
      try {
        const pixelSource =
          source === undefined ? undefined : pixelSourceFor(state, source, frame.surface, frame);
        strokeRasterPath(
          frame.surface,
          path,
          style,
          localMatrix,
          color,
          frame.clip,
          options,
          pixelSource,
        );
      } catch (error) {
        throw rasterFailure(error, 'No se pudo trazar el contorno');
      }
    },
    showGlyphs(run) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      if (
        run.fill === undefined &&
        run.stroke === undefined &&
        run.fillSource === undefined &&
        run.strokeSource === undefined
      ) {
        return;
      }
      const { font, codes, codeLengths, offsets, yOffsets, fontSize, horizontalScale, rise } = run;
      const { textMatrix } = run;
      const matrix = translateMatrix(run.matrix, frame.originX, frame.originY);
      const fillPaint = resolvePaintOptions(
        state,
        frame,
        run.fillAlpha ?? 1,
        run.blendMode ?? 'normal',
        run.softMask,
      );
      const strokePaint = resolvePaintOptions(
        state,
        frame,
        run.strokeAlpha ?? 1,
        run.blendMode ?? 'normal',
        run.softMask,
      );
      const fillSource =
        run.fillSource === undefined
          ? undefined
          : pixelSourceFor(state, run.fillSource, frame.surface, frame);
      const strokeSource =
        run.strokeSource === undefined
          ? undefined
          : pixelSourceFor(state, run.strokeSource, frame.surface, frame);
      const fillColor = run.fill ?? FALLBACK_COLOR;
      for (let index = 0; index < codes.length; index++) {
        const code = codes[index];
        if (code === undefined) continue;
        const length = codeLengths[index] ?? 1;
        const offset = offsets[index] ?? 0;
        const yOffset = yOffsets[index] ?? 0;
        const outline = font.outline(code, length);
        if (outline === undefined || outline.verbs.length === 0) continue;
        const local: Matrix = {
          a: fontSize * horizontalScale,
          b: 0,
          c: 0,
          d: fontSize,
          e: offset,
          f: rise + yOffset,
        };
        const glyphMatrix = multiply(local, textMatrix);
        if (run.fill !== undefined || run.fillSource !== undefined) {
          const pixelMatrix = multiply(glyphMatrix, matrix);
          try {
            const deviceOutline = transformPath(outline, pixelMatrix);
            if (fillSource !== undefined) {
              fillPathWithSource(
                frame.surface,
                deviceOutline,
                'nonzero',
                fillSource,
                frame.clip,
                fillPaint,
              );
            } else {
              fillRasterPath(
                frame.surface,
                deviceOutline,
                'nonzero',
                fillColor,
                frame.clip,
                fillPaint,
              );
            }
          } catch (error) {
            throw rasterFailure(error, 'No se pudo rellenar un glifo');
          }
        }
        if (run.stroke !== undefined) {
          const userPath = transformPath(outline, glyphMatrix);
          try {
            strokeRasterPath(
              frame.surface,
              userPath,
              run.stroke.style,
              matrix,
              run.stroke.color,
              frame.clip,
              strokePaint,
              strokeSource,
            );
          } catch (error) {
            throw rasterFailure(error, 'No se pudo trazar un glifo');
          }
        }
      }
    },
    drawImage(image, matrix, paint, stencil) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      const localMatrix = translateMatrix(matrix, frame.originX, frame.originY);
      const options = resolvePaintOptions(
        state,
        frame,
        paint?.alpha ?? 1,
        paint?.blendMode ?? 'normal',
        paint?.softMask,
      );
      try {
        const ink =
          stencil === undefined
            ? undefined
            : createStencilInk(
                stencil,
                frame.originX,
                frame.originY,
                state.paintSources,
                tileTargetFactory(state),
                paintBounds(frame.surface, frame.clip),
              );
        drawRasterImage(
          frame.surface,
          image,
          localMatrix,
          state.imageBudget,
          frame.clip,
          options,
          ink,
        );
      } catch (error) {
        if (error instanceof ImageError || error instanceof RasterError) {
          throw new PdfError(`No se pudo dibujar la imagen: ${error.message}`, undefined, {
            cause: error,
          });
        }
        throw error;
      }
    },
    paintShading(source, paint) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined || isEmptyClip(frame.clip)) return;
      const surface = frame.surface;
      const clip = frame.clip;
      const bounds = paintBounds(surface, clip);
      if (bounds.left >= bounds.right || bounds.top >= bounds.bottom) return;
      const options = resolvePaintOptions(
        state,
        frame,
        paint?.alpha ?? 1,
        paint?.blendMode ?? 'normal',
        paint?.softMask,
      );
      try {
        const { pixels, area } = createShadingFill(
          source,
          frame.originX,
          frame.originY,
          state.paintSources,
          bounds,
        );
        const sample = new Float64Array(4);
        for (let row = area.top; row < area.bottom; row++) {
          for (let column = area.left; column < area.right; column++) {
            let coverage = 1;
            if (clip?.mask !== undefined) {
              coverage = clipCoverageAt(clip, column, row);
              if (coverage <= 0) continue;
            }
            pixels.sample(column + 0.5, row + 0.5, sample);
            if (!((sample[3] ?? 0) > 0)) continue;
            compositePixel(
              surface,
              column,
              row,
              sample[0] ?? 0,
              sample[1] ?? 0,
              sample[2] ?? 0,
              sample[3] ?? 0,
              coverage,
              options,
            );
          }
        }
      } catch (error) {
        throw rasterFailure(error, 'No se pudo pintar el sombreado');
      }
    },
    clipPath(path, rule, matrix) {
      const frame = currentFrame(frames);
      if (frame.surface === undefined) return;
      state.clipOperations += 1;
      if (state.clipOperations > MAX_CLIP_OPERATIONS) {
        frame.clip = emptyClip();
        throw new PdfError(`La página supera el tope de ${MAX_CLIP_OPERATIONS} recortes`);
      }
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
    beginTransparencyGroup(request) {
      beginTransparencyGroup(frames, state, request);
    },
    endTransparencyGroup() {
      endTransparencyGroup(frames, state);
    },
    setSoftMask(paintMask, options) {
      return createSoftMask(frames, state, paintMask, options);
    },
  };
}

function paintBounds(surface: Surface, clip: Clip | undefined): PixelWindow {
  return {
    left: Math.max(0, clip?.left ?? 0),
    top: Math.max(0, clip?.top ?? 0),
    right: Math.min(surface.width, clip?.right ?? surface.width),
    bottom: Math.min(surface.height, clip?.bottom ?? surface.height),
  };
}

function pixelSourceFor(
  state: SharedRenderState,
  source: PaintSource,
  surface: Surface,
  frame: { readonly originX: number; readonly originY: number; readonly clip: Clip | undefined },
): PixelSource {
  try {
    return createPixelSource(
      source,
      frame.originX,
      frame.originY,
      state.paintSources,
      tileTargetFactory(state),
      paintBounds(surface, frame.clip),
    );
  } catch (error) {
    throw rasterFailure(error, 'No se pudo preparar la pintura');
  }
}

function createSoftMask(
  frames: TargetState['frames'],
  state: SharedRenderState,
  paintMask: (target: DrawTarget) => void,
  options: SoftMaskOptions,
): SoftMaskHandle {
  const frame = frames[frames.length - 1];
  if (frame === undefined || frame.surface === undefined) return storeEmptyMask(state);
  const bounds = options.bounds;
  if (
    !Number.isFinite(bounds.left) ||
    !Number.isFinite(bounds.top) ||
    !Number.isFinite(bounds.right) ||
    !Number.isFinite(bounds.bottom)
  ) {
    throw new PdfError('Los límites de la máscara suave no son finitos');
  }
  const frameRight = frame.originX + frame.surface.width;
  const frameBottom = frame.originY + frame.surface.height;
  const left = Math.max(frame.originX, Math.floor(bounds.left));
  const top = Math.max(frame.originY, Math.floor(bounds.top));
  const right = Math.min(frameRight, Math.ceil(bounds.right));
  const bottom = Math.min(frameBottom, Math.ceil(bounds.bottom));
  const outside = outsideMaskValue(options);
  if (right <= left || bottom <= top) return storeEmptyMask(state, outside);
  const width = right - left;
  const height = bottom - top;
  let maskSurface: Surface;
  try {
    const pixels = validateTransparencyLayer(width, height);
    chargeMaskBudget(state.transparencyBudget, pixels);
    maskSurface =
      options.kind === 'alpha'
        ? createTransparentSurface(width, height)
        : createSurface(width, height, options.backdrop);
  } catch (error) {
    throw rasterFailure(error, 'No se pudo crear la máscara suave');
  }
  const maskTargetState = createTargetState(maskSurface, left, top, state);
  try {
    paintMask(maskTargetState.target);
  } catch (error) {
    throw rasterFailure(error, 'No se pudo dibujar la máscara suave');
  }
  const clip = maskTargetState.frames[0]?.clip;
  const values = new Float32Array(width * height);
  const pixels = maskSurface.pixels;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = y * width + x;
      const offset = index * CHANNELS;
      let value: number;
      if (options.kind === 'alpha') {
        value = (pixels[offset + 3] ?? 0) / MAX_CHANNEL;
      } else {
        const red = (pixels[offset] ?? 0) / MAX_CHANNEL;
        const green = (pixels[offset + 1] ?? 0) / MAX_CHANNEL;
        const blue = (pixels[offset + 2] ?? 0) / MAX_CHANNEL;
        value = clampUnit(LUMINANCE_RED * red + LUMINANCE_GREEN * green + LUMINANCE_BLUE * blue);
      }
      if (options.transfer !== undefined) value = transferValue(options.transfer, value);
      if (clip !== undefined) value = outside + (value - outside) * clipCoverageAt(clip, x, y);
      values[index] = value;
    }
  }
  const handle: SoftMaskHandle = { kind: 'soft-mask' };
  state.masks.set(handle, { left, top, width, height, values, outside });
  return handle;
}

function chargeMaskBudget(budget: TransparencyBudget, pixels: number): void {
  const bytes = pixels * CHANNELS * 2;
  const work = pixels * 2;
  if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(work)) {
    throw new RasterError('La máscara suave supera el tamaño máximo');
  }
  chargeTransparencyBudget(budget, bytes, work);
}

function outsideMaskValue(options: SoftMaskOptions): number {
  const { red, green, blue } = options.backdrop;
  const luminance = LUMINANCE_RED * red + LUMINANCE_GREEN * green + LUMINANCE_BLUE * blue;
  const value = options.kind === 'alpha' ? 0 : clampUnit(luminance / MAX_CHANNEL);
  return options.transfer === undefined ? value : transferValue(options.transfer, value);
}

function transferValue(transfer: Float32Array, value: number): number {
  return transfer[Math.round(value * (transfer.length - 1))] ?? 0;
}

function storeEmptyMask(state: SharedRenderState, outside = 0): SoftMaskHandle {
  const handle: SoftMaskHandle = { kind: 'soft-mask' };
  state.masks.set(handle, {
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    values: new Float32Array(0),
    outside,
  });
  return handle;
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

function tileTargetFactory(state: SharedRenderState): (surface: Surface) => DrawTarget {
  return (surface) => createTargetState(surface, 0, 0, state).target;
}
