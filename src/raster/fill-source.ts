import { clipCoverageAt, type Clip } from './clip-region.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import { rasterizeEdges, type CoverageSink, type WorkCharge } from './coverage.ts';
import { buildPathEdges } from './edges.ts';
import type { FillRule } from './fill.ts';
import { chargeFlattening } from './flatten.ts';
import type { PixelSource } from './paint-source.ts';
import type { Path } from './path.ts';
import { RasterError } from './raster-error.ts';
import type { Surface } from './surface.ts';

const SOURCE_PIXEL_WORK = 8;

export function fillPathWithSource(
  surface: Surface,
  path: Path,
  rule: FillRule,
  source: PixelSource,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): void {
  if (rule !== 'nonzero' && rule !== 'even-odd') {
    throw new RasterError(`Regla de relleno desconocida: ${String(rule)}`);
  }
  const edges = buildPathEdges(path, surface.height, chargeFlattening(charge));
  if (edges.count === 0) return;
  const sink = sourceSink(surface, source, clip, paint, charge);
  rasterizeEdges(
    edges,
    rule === 'even-odd',
    surface.width,
    surface.height,
    sink,
    clip?.top ?? 0,
    clip?.bottom ?? surface.height,
    charge,
    surface.stripes,
  );
}

export function sourceSink(
  surface: Surface,
  source: PixelSource,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): CoverageSink {
  const scratch = new Float64Array(4);
  return {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      if (clip !== undefined && (row < clip.top || row >= clip.bottom)) return;
      charge?.((endColumn - startColumn) * SOURCE_PIXEL_WORK);
      const left = clip === undefined ? startColumn : Number(clip.left);
      const right = clip === undefined ? endColumn : Number(clip.right);
      const mask = clip?.mask;
      let running = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        const coverage = running + (rowArea[column] ?? 0);
        if (coverage <= 0) continue;
        if (column < left || column >= right) continue;
        let effective = Math.min(coverage, 1);
        if (clip !== undefined && mask !== undefined) {
          effective *= clipCoverageAt(clip, column, row);
          if (effective <= 0) continue;
        }
        source.sample(column + 0.5, row + 0.5, scratch);
        const alpha = scratch[3] ?? 0;
        if (!(alpha > 0)) continue;
        compositePixel(
          surface,
          column,
          row,
          scratch[0] ?? 0,
          scratch[1] ?? 0,
          scratch[2] ?? 0,
          alpha,
          effective,
          paint,
          effective,
          Math.min(coverage, 1),
        );
      }
    },
  };
}
