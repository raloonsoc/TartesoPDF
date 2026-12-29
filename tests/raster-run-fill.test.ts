import { expect, test } from 'bun:test';
import { intersectPathClip } from '../src/raster/clip.ts';
import { type Clip, clipCoverageAt } from '../src/raster/clip-region.ts';
import { compositePixel, type PaintOptions } from '../src/raster/composite.ts';
import { rasterizeEdges } from '../src/raster/coverage.ts';
import { buildPathEdges } from '../src/raster/edges.ts';
import { fillPathExactly } from '../src/raster/fill.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { type Color, createSurface, type Surface } from '../src/raster/surface.ts';

const SIDE = 200;
const CASES = 40;
const PAPER: Color = { red: 250, green: 240, blue: 200 };
const INK: Color = { red: 20, green: 90, blue: 160 };

function polygon(points: readonly number[]): Path {
  const verbs = points.flatMap((_, index) => {
    if (index % 2 === 1) return [];
    return [index === 0 ? PathVerb.move : PathVerb.line];
  });
  return {
    verbs: Uint8Array.from([...verbs, PathVerb.close]),
    points: Float64Array.from(points),
  };
}

function scribble(seed: number, corners: number): Path {
  let state = seed;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state / 2 ** 32) * (SIDE + 40) - 20;
  };
  return polygon(Array.from({ length: corners * 2 }, next));
}

function cellCoverage(path: Path, evenOdd: boolean): Float64Array {
  const cells = new Float64Array(SIDE * SIDE);
  rasterizeEdges(buildPathEdges(path, SIDE), evenOdd, SIDE, SIDE, {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      let running = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        cells[row * SIDE + column] = Math.min(1, running + (rowArea[column] ?? 0));
      }
    },
  });
  return cells;
}

function paintedByCell(
  path: Path,
  evenOdd: boolean,
  clip: Clip | undefined,
  paint: PaintOptions,
): Surface {
  const surface = createSurface(SIDE, SIDE, PAPER);
  for (const [index, coverage] of cellCoverage(path, evenOdd).entries()) {
    const column = index % SIDE;
    const row = Math.floor(index / SIDE);
    const visible = clip === undefined ? 1 : clipCoverageAt(clip, column, row);
    const { red, green, blue } = INK;
    const weight = coverage * visible;
    compositePixel(surface, column, row, red / 255, green / 255, blue / 255, 1, weight, paint);
  }
  return surface;
}

function largestDifference(first: Surface, second: Surface): number {
  return first.pixels.reduce(
    (largest, value, index) => Math.max(largest, Math.abs(value - (second.pixels[index] ?? 0))),
    0,
  );
}

function plainPaint(opacity: number): PaintOptions {
  return { opacity, blendMode: 'normal', softMask: undefined, knockout: undefined };
}

test('un relleno pintado por tramos coincide con el pintado celda a celda', () => {
  const slanted = intersectPathClip(
    { width: SIDE, height: SIDE },
    undefined,
    polygon([10.3, 5.2, 190.4, 60.7, 90.1, 188.6]),
    'nonzero',
  ).clip;
  const boxed = intersectPathClip(
    { width: SIDE, height: SIDE },
    undefined,
    polygon([33, 40, 150, 40, 150, 170, 33, 170]),
    'nonzero',
  ).clip;
  for (let seed = 1; seed <= CASES; seed++) {
    const path = scribble(seed, 3 + (seed % 9));
    const evenOdd = seed % 2 === 0;
    const clip = [undefined, slanted, boxed][seed % 3];
    const paint = plainPaint(seed % 4 === 0 ? 0.4 : 1);
    const surface = createSurface(SIDE, SIDE, PAPER);
    fillPathExactly(surface, path, evenOdd ? 'even-odd' : 'nonzero', INK, clip, paint);
    expect(largestDifference(surface, paintedByCell(path, evenOdd, clip, paint))).toBeLessThan(2);
  }
});

test('un recorte con la misma forma que un relleno guarda su cobertura celda a celda', () => {
  for (let seed = 1; seed <= CASES; seed++) {
    const path = scribble(seed, 3 + (seed % 9));
    const evenOdd = seed % 2 === 0;
    const rule = evenOdd ? 'even-odd' : 'nonzero';
    const { clip } = intersectPathClip({ width: SIDE, height: SIDE }, undefined, path, rule);
    const cells = cellCoverage(path, evenOdd);
    const largest = cells.reduce((worst, coverage, index) => {
      const clipped = clipCoverageAt(clip, index % SIDE, Math.floor(index / SIDE));
      return Math.max(worst, Math.abs(clipped - Math.max(0, coverage)));
    }, 0);
    expect(largest).toBeLessThan(2e-4);
  }
});
