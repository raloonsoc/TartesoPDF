import { expect, test } from 'bun:test';
import type { PaintOptions } from '../src/raster/composite.ts';
import { drawImage, type RasterMatrix } from '../src/raster/draw-image.ts';
import { fillPath } from '../src/raster/fill.ts';
import { fillPathWithSource } from '../src/raster/fill-source.ts';
import { type Path, PathVerb } from '../src/raster/path.ts';
import { createSurface, type Surface } from '../src/raster/surface.ts';

const SIDE = 512;
const WHITE = { red: 255, green: 255, blue: 255 };
const BLACK = { red: 0, green: 0, blue: 0 };
const OUTSIDE = 0.5;
const LEFT = 100;
const TOP = 60;
const WIDTH = 200;
const HEIGHT = 300;
const OPACITY = 0.75;
const COVER: Path = {
  verbs: Uint8Array.of(PathVerb.move, PathVerb.line, PathVerb.line, PathVerb.line, PathVerb.close),
  points: Float64Array.of(-10, -10, SIDE + 10, -10, SIDE + 10, SIDE + 10, -10, SIDE + 10),
};
const TURNED: RasterMatrix = { a: 150, b: 150, c: -150, d: 150, e: 256, f: -900 };
const UPRIGHT: RasterMatrix = { a: 75, b: 0, c: 0, d: 75, e: -20, f: -20 };

function levelAt(x: number, y: number): number {
  const inside = x >= LEFT && x < LEFT + WIDTH && y >= TOP && y < TOP + HEIGHT;
  return inside ? ((x + 3 * y) % 9) / 8 : OUTSIDE;
}

const PAINT: PaintOptions = {
  opacity: OPACITY,
  blendMode: 'normal',
  knockout: undefined,
  softMask: {
    left: LEFT,
    top: TOP,
    width: WIDTH,
    height: HEIGHT,
    outside: OUTSIDE,
    values: Float32Array.from({ length: WIDTH * HEIGHT }, (_, index) =>
      levelAt(LEFT + (index % WIDTH), TOP + Math.floor(index / WIDTH)),
    ),
  },
};

function drawBlackImage(surface: Surface, matrix: RasterMatrix): void {
  const row = new Uint8Array(3 * 8);
  const rows = () => Array.from({ length: 8 }, () => row).values();
  const image = { width: 8, height: 8, format: 'rgb', rows } as const;
  drawImage(surface, image, matrix, undefined, undefined, PAINT);
}

test.each([
  {
    name: 'un trazado de color liso',
    draw: (surface: Surface) => fillPath(surface, COVER, 'nonzero', BLACK, undefined, PAINT),
  },
  {
    name: 'un trazado con una fuente de colores',
    draw: (surface: Surface) =>
      fillPathWithSource(
        surface,
        COVER,
        'nonzero',
        { sample: (_x, _y, out) => out.set([0, 0, 0, 1]) },
        undefined,
        PAINT,
      ),
  },
  {
    name: 'una imagen recta',
    draw: (surface: Surface) => drawBlackImage(surface, UPRIGHT),
  },
  {
    name: 'una imagen girada',
    draw: (surface: Surface) => drawBlackImage(surface, TURNED),
  },
])('$name se pinta con la opacidad de la máscara suave en cada píxel', ({ draw }) => {
  const surface = createSurface(SIDE, SIDE, WHITE);

  draw(surface);

  let worst = 0;
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      const expected = 255 * (1 - OPACITY * levelAt(x, y));
      const offset = 4 * (y * SIDE + x);
      for (let channel = 0; channel < 3; channel++) {
        const level = surface.pixels[offset + channel] ?? 0;
        worst = Math.max(worst, Math.abs(level - expected));
      }
    }
  }
  expect(worst).toBeLessThanOrEqual(1);
});
