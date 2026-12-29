import type {
  DeviceBounds,
  DrawTarget,
  GroupBox,
  RepeatableGroup,
} from '../content/draw-target.ts';
import type { Matrix } from '../content/matrix.ts';
import { isEmptyClip } from '../raster/clip-region.ts';
import { clipLayer } from '../raster/clipped-layer.ts';
import { createTransparentSurface, paintsRow, type SurfaceSize } from '../raster/surface.ts';
import { compositeTransparencyLayer } from '../raster/transparency.ts';
import type { DetachedPainter } from './frame-paint.ts';
import {
  acceptsTiles,
  findTile,
  type GroupPlacement,
  type GroupTile,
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

type GroupPainter = (target: DrawTarget, matrix: Matrix) => boolean;

type PaintedTile = {
  readonly tile: GroupTile;
  readonly complete: boolean;
  readonly failure: unknown;
};

type TileArea = SurfaceSize & {
  readonly left: number;
  readonly top: number;
};

const MAX_TILE_SIDE = 64;

export function drawRepeatedGroup(
  state: SharedRenderState,
  frame: Frame,
  paintDetached: DetachedPainter,
  group: RepeatableGroup,
  paint: GroupPainter,
): boolean {
  if (!fitsInTile(group.request.bounds)) return false;
  if (!acceptsTiles(state.groupTiles, group)) return false;
  if (frame.knockout !== undefined || frame.coverage !== undefined) return false;
  const placement = placeGroup(group);
  if (placement === undefined) return false;
  const area = tileArea(group.box, placement.matrix);
  if (!isShown(frame, placement, area)) return true;
  const look = group.look();
  if (look === undefined) return false;
  const key = `${look} ${placement.key}`;
  chargeLayerWork(state, area.width, area.height);
  const known = findTile(state.groupTiles, group.form, key);
  if (known !== undefined) {
    composeTile(state, frame, group, placement, known);
    return true;
  }
  const { tile, complete, failure } = paintGroupTile(
    state,
    paintDetached,
    area,
    placement.matrix,
    paint,
  );
  if (complete) storeTile(state.groupTiles, group.form, key, tile);
  composeTile(state, frame, group, placement, tile);
  if (failure !== undefined) throw failure;
  return true;
}

function fitsInTile({ left, top, right, bottom }: DeviceBounds): boolean {
  return right - left <= MAX_TILE_SIDE && bottom - top <= MAX_TILE_SIDE;
}

function isShown(frame: Frame, { column, row }: GroupPlacement, tile: TileArea): boolean {
  const extent = frame.canvas?.extent;
  if (extent === undefined || isEmptyClip(frame.clip)) return false;
  const visible = frame.clip ?? { left: 0, top: 0, right: extent.width, bottom: extent.height };
  const left = column + tile.left - frame.originX;
  const top = row + tile.top - frame.originY;
  if (left + tile.width <= visible.left || left >= visible.right) return false;
  const last = Math.min(visible.bottom, top + tile.height);
  for (let line = Math.max(visible.top, top); line < last; line++) {
    if (paintsRow(extent, line)) return true;
  }
  return false;
}

function paintGroupTile(
  state: SharedRenderState,
  paintDetached: DetachedPainter,
  { left, top, width, height }: TileArea,
  matrix: Matrix,
  paint: GroupPainter,
): PaintedTile {
  chargeLayerWork(state, width, height);
  let complete = false;
  let failure: unknown;
  const degraded = state.degradations;
  const layer = createTransparentSurface(width, height);
  state.groupTiles.painting += 1;
  try {
    const { surface } = paintDetached(layer, left, top, (target) => {
      try {
        complete = paint(target, matrix);
      } catch (error) {
        failure = error;
      }
    });
    const sound = complete && state.degradations === degraded;
    return { tile: { surface, left, top }, complete: sound, failure };
  } finally {
    state.groupTiles.painting -= 1;
  }
}

function tileArea({ left, bottom, right, top }: GroupBox, { a, b, c, d, e, f }: Matrix): TileArea {
  const x = a * left + c * bottom + e;
  const y = b * left + d * bottom + f;
  const [across, slant] = [a * (right - left), c * (top - bottom)];
  const [skew, down] = [b * (right - left), d * (top - bottom)];
  const firstColumn = Math.floor(x + Math.min(0, across) + Math.min(0, slant));
  const firstRow = Math.floor(y + Math.min(0, skew) + Math.min(0, down));
  const lastColumn = Math.ceil(x + Math.max(0, across) + Math.max(0, slant));
  const lastRow = Math.ceil(y + Math.max(0, skew) + Math.max(0, down));
  return {
    left: firstColumn,
    top: firstRow,
    width: Math.max(1, lastColumn - firstColumn),
    height: Math.max(1, lastRow - firstRow),
  };
}

function composeTile(
  state: SharedRenderState,
  frame: Frame,
  { request }: RepeatableGroup,
  { column, row }: GroupPlacement,
  tile: GroupTile,
): void {
  const { canvas } = frame;
  if (canvas === undefined) return;
  const destinationLeft = column + tile.left - frame.originX;
  const destinationTop = row + tile.top - frame.originY;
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
