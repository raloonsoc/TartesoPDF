import type { DrawTarget, PaintSource } from '../content/draw-target.ts';
import type { PixelWindow } from '../raster/mesh.ts';
import type { PixelSource } from '../raster/paint-source.ts';
import type { Surface } from '../raster/surface.ts';
import { paintBounds } from './paint-region.ts';
import { createPixelSource, type PaintArea } from './paint-source.ts';
import { type Frame, rasterFailure, type SharedRenderState } from './raster-transparency.ts';

export type TileTargetFactory = (surface: Surface) => DrawTarget;

export function paintArea(
  state: SharedRenderState,
  frame: Frame,
  painted: () => PixelWindow,
): PaintArea {
  return { visible: paintBounds(frame.surface, frame.clip), painted, charge: state.charge };
}

export function pixelSourceFor(
  state: SharedRenderState,
  source: PaintSource,
  frame: Frame,
  createTileTarget: TileTargetFactory,
  painted = () => paintBounds(frame.surface, frame.clip),
): PixelSource {
  try {
    return createPixelSource(
      source,
      frame.originX,
      frame.originY,
      state.paintSources,
      createTileTarget,
      paintArea(state, frame, painted),
    );
  } catch (error) {
    throw rasterFailure(error, 'No se pudo preparar la pintura');
  }
}
