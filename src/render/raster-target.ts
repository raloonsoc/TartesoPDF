import type { DrawTarget } from '../content/draw-target.ts';
import { fillPath } from '../raster/fill.ts';
import { transformPath } from '../raster/path.ts';
import { strokePath } from '../raster/stroke.ts';
import type { Surface } from '../raster/surface.ts';

export function createRasterTarget(surface: Surface): DrawTarget {
  return {
    fillPath(path, rule, matrix, color) {
      fillPath(surface, transformPath(path, matrix), rule, color);
    },
    strokePath(path, style, matrix, color) {
      strokePath(surface, path, style, matrix, color);
    },
  };
}
