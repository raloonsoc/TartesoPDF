import type { DrawTarget, PaintSource } from '../content/draw-target.ts';
import type { Clip } from '../raster/clip-region.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import type { Surface } from '../raster/surface.ts';
import { paintBounds } from './paint-region.ts';
import { createPixelSource, type PaintArea } from './paint-source.ts';
import { type Frame, rasterFailure, type SharedRenderState } from './raster-transparency.ts';

export type DetachedPaint = {
  readonly surface: Surface;
  readonly clip: Clip | undefined;
};

export type DetachedPainter = (
  surface: Surface,
  originX: number,
  originY: number,
  paint: (target: DrawTarget) => void,
) => DetachedPaint;

export type TilePainter = (surface: Surface, paint: (target: DrawTarget) => void) => void;

export function paintArea(
  state: SharedRenderState,
  frame: Frame,
  painted: () => PixelWindow,
): PaintArea {
  return {
    visible: paintBounds(frame.canvas?.extent, frame.clip),
    stripes: frame.canvas?.extent.stripes,
    painted,
    charge: state.charge,
  };
}

export function pixelSourceFor(
  state: SharedRenderState,
  source: PaintSource,
  frame: Frame,
  paintTile: TilePainter,
  painted = () => paintBounds(frame.canvas?.extent, frame.clip),
): PixelSource {
  try {
    return createPixelSource(
      source,
      frame.originX,
      frame.originY,
      state.paintSources,
      paintTile,
      paintArea(state, frame, painted),
    );
  } catch (error) {
    throw rasterFailure(error, 'No se pudo preparar la pintura');
  }
}
