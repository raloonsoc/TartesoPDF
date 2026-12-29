import { type ClipBudget, releaseCanvasBytes, reserveCanvasBytes } from '../raster/clip-budget.ts';
import {
  createFlood,
  type Flood,
  floodBytes,
  floodClip,
  type MaskedClip,
  settleFlood,
} from '../raster/clip-flood.ts';
import type { WorkCharge } from '../raster/coverage.ts';
import type { Color, Surface, SurfaceSize } from '../raster/surface.ts';

export type SurfaceExtent = SurfaceSize & Pick<Surface, 'stripes'>;

export class Canvas {
  readonly extent: SurfaceExtent;
  readonly #surface: Surface;
  #shape: Uint8ClampedArray | undefined;
  #flood: Flood | undefined;

  constructor(surface: Surface, shape?: Uint8ClampedArray) {
    this.#surface = surface;
    this.#shape = shape;
    this.extent = { width: surface.width, height: surface.height, stripes: surface.stripes };
  }

  flood(clip: MaskedClip, color: Color, budget: ClipBudget, charge: WorkCharge): boolean {
    if (this.#flood === undefined) {
      if (!reserveCanvasBytes(budget, floodBytes(this.#surface.height))) return false;
      this.#flood = createFlood(this.#surface, this.#shape);
    }
    floodClip(this.#flood, clip, color, charge);
    return true;
  }

  trackShape(shape: Uint8ClampedArray): void {
    this.surface();
    this.#shape = shape;
    if (this.#flood !== undefined) this.#flood = createFlood(this.#surface, shape);
  }

  release(budget: ClipBudget): void {
    if (this.#flood === undefined) return;
    this.#flood = undefined;
    releaseCanvasBytes(budget, floodBytes(this.#surface.height));
  }

  surface(charge?: WorkCharge): Surface {
    if (this.#flood !== undefined) settleFlood(this.#flood, charge);
    return this.#surface;
  }
}
