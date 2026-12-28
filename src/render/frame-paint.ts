import type { DrawTarget, PaintSource } from '../content/draw-target.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import type { Surface } from '../raster/surface.ts';
import { paintBounds } from './paint-region.ts';
import { createPixelSource, type PaintArea } from './paint-source.ts';
import { type Frame, rasterFailure, type SharedRenderState } from './raster-transparency.ts';

export type TilePainter = (surface: Surface, paint: (target: DrawTarget) => void) => void;

export function paintArea(
  state: SharedRenderState,
  frame: Frame,
  painted: () => PixelWindow,
): PaintArea {
  const extent = {
    left: 0,
    top: 0,
    right: frame.surface?.width ?? 0,
    bottom: frame.surface?.height ?? 0,
  };
  return {
    visible: paintBounds(frame.surface, frame.clip),
    extent,
    stripes: frame.surface?.stripes,
    painted,
    charge: state.charge,
  };
}

export function pixelSourceFor(
  state: SharedRenderState,
  source: PaintSource,
  frame: Frame,
  paintTile: TilePainter,
  painted = () => paintBounds(frame.surface, frame.clip),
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
