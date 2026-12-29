import type { DeviceBounds, DrawTarget, RepeatableGroup } from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { isEmptyClip } from '../raster/clip-region.ts';
import { clipLayer } from '../raster/clipped-layer.ts';
import { createTransparentSurface, paintsRow, type SurfaceSize } from '../raster/surface.ts';
import { compositeTransparencyLayer } from '../raster/transparency.ts';
import type { DetachedPainter } from './frame-paint.ts';
import {
  findTile,
  type GroupTile,
  isRepeatedOften,
  placeGroup,
  storeTile,
} from './group-tile-store.ts';
import {
  chargeLayerWork,
  clampUnit,
  type Frame,
  rasterFailure,
  resolveSoftMask,
  type SharedRenderState,
  showBackdrop,
} from './raster-transparency.ts';

type GroupPainter = (target: DrawTarget, matrix: Matrix) => void;

const MAX_TILE_SIDE = 64;

export function drawRepeatedGroup(
  state: SharedRenderState,
  frame: Frame,
  paintDetached: DetachedPainter,
  group: RepeatableGroup,
  paint: GroupPainter,
): boolean {
  if (!isRepeatedOften(state.groupTiles, group.form)) return false;
  const { bounds } = group.request;
  if (bounds.right - bounds.left > MAX_TILE_SIDE || bounds.bottom - bounds.top > MAX_TILE_SIDE) {
    return false;
  }
  if (frame.knockout !== undefined || frame.coverage !== undefined) return false;
  if (!isShown(frame, bounds)) return true;
  const look = group.look();
  if (look === undefined) return false;
  const { key, matrix, column, row } = placeGroup(group, look);
  let tile = findTile(state.groupTiles, group.form, key);
  if (tile === undefined) {
    tile = paintGroupTile(state, paintDetached, group, matrix, paint);
    storeTile(state.groupTiles, group.form, key, tile);
  }
  composeTile(state, frame, group, tile, column + tile.left, row + tile.top);
  return true;
}

function isShown(frame: Frame, bounds: DeviceBounds): boolean {
  const extent = frame.canvas?.extent;
  if (extent === undefined || isEmptyClip(frame.clip)) return false;
  const area = frame.clip ?? { left: 0, top: 0, right: extent.width, bottom: extent.height };
  const left = Math.floor(bounds.left) - frame.originX;
  const right = Math.ceil(bounds.right) - frame.originX;
  if (right <= area.left || left >= area.right) return false;
  const first = Math.max(area.top, Math.floor(bounds.top) - frame.originY);
  const last = Math.min(area.bottom, Math.ceil(bounds.bottom) - frame.originY);
  for (let row = first; row < last; row++) {
    if (paintsRow(extent, row)) return true;
  }
  return false;
}

function paintGroupTile(
  state: SharedRenderState,
  paintDetached: DetachedPainter,
  { request: { bounds }, matrix }: RepeatableGroup,
  placed: Matrix,
  paint: GroupPainter,
): GroupTile {
  const left = Math.floor(bounds.left - matrix.e + placed.e);
  const top = Math.floor(bounds.top - matrix.f + placed.f);
  const size: SurfaceSize = {
    width: Math.max(1, Math.ceil(bounds.right - matrix.e + placed.e) - left),
    height: Math.max(1, Math.ceil(bounds.bottom - matrix.f + placed.f) - top),
  };
  chargeLayerWork(state, size.width, size.height);
  const { surface } = paintDetached(
    createTransparentSurface(size.width, size.height),
    left,
    top,
    (target) => {
      paint(target, placed);
    },
  );
  return { surface, left, top };
}

function composeTile(
  state: SharedRenderState,
  frame: Frame,
  { request }: RepeatableGroup,
  tile: GroupTile,
  left: number,
  top: number,
): void {
  const { canvas } = frame;
  if (canvas === undefined) return;
  const destinationLeft = left - frame.originX;
  const destinationTop = top - frame.originY;
  chargeLayerWork(state, tile.surface.width, tile.surface.height);
  try {
    if (request.blendMode !== 'normal') showBackdrop(state, frame);
    compositeTransparencyLayer(
      canvas.surface(),
      destinationLeft,
      destinationTop,
      clipLayer(tile.surface, destinationLeft, destinationTop, frame.clip),
      {
        isolated: true,
        opacity: clampUnit(request.alpha),
        blendMode: request.blendMode,
        softMask: resolveSoftMask(state, request.softMask, frame),
        knockout: undefined,
        sourceShape: undefined,
        destinationShape: frame.shape,
      },
      state.transparencyBudget,
    );
  } catch (error) {
    throw rasterFailure(error, 'No se pudo componer el grupo de transparencia');
  }
}
