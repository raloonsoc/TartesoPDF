import { describe, expect, test } from 'bun:test';
import { decodeJpx, type JpxImage } from '../src/images/jpx.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import {
  RAMP_COMPONENT_LEVELS,
  RAMP_IRREVERSIBLE,
  RAMP_LAYERS,
  RAMP_SUBSAMPLED,
  RAMP_TILE_LEVELS,
  RAMP_TILED_COLOR,
} from './jpx-ramp-fixtures.ts';

const WIDTH = 64;
const HEIGHT = 48;
const TILE_SIDE = 32;
const INTERIOR_TOLERANCE = 1;
const EDGE_TOLERANCE = 4;

type Ramp = (x: number, y: number) => number;

const RED: Ramp = (x, y) => 2 * x + 2 * y + 10;
const GREEN: Ramp = (x, y) => 2 * x + y + 20;
const BLUE: Ramp = (x, y) => x + 2 * y + 30;
const BLUE_CHROMA: Ramp = (x, y) => 4 * x + 2 * y + 10;
const RED_CHROMA: Ramp = (x, y) => 2 * x + 4 * y + 20;

function scaled(fixture: string, halvings: number): JpxImage {
  return decodeJpx(fromBase64(fixture), undefined, {
    target: { width: WIDTH / 2 ** halvings, height: HEIGHT / 2 ** halvings, reduceFrom: 0 },
  });
}

// La extensión simétrica de la wavelet desvía las muestras del borde de la
// imagen y de cada baldosa; las del interior de una rampa son exactas.
function expectRamps(
  image: JpxImage,
  halvings: number,
  ramps: readonly Ramp[],
  tileSide = Math.max(WIDTH, HEIGHT),
): void {
  const tile = tileSide / 2 ** halvings;
  expect(image.problem).toBeUndefined();
  expect([image.width, image.height]).toEqual([WIDTH / 2 ** halvings, HEIGHT / 2 ** halvings]);
  const rows = image.rows(image.colors);
  for (let y = 0; y < image.height; y++) {
    const next = rows.next();
    if (next.done) throw new Error('faltan filas');
    for (let x = 0; x < image.width; x++) {
      const edge = [x, y].some((at) => at % tile === 0 || at % tile === tile - 1);
      const last = x === image.width - 1 || y === image.height - 1;
      for (const [component, ramp] of ramps.entries()) {
        const actual = next.value[x * ramps.length + component] ?? -1;
        expect(Math.abs(actual - ramp(x, y))).toBeLessThanOrEqual(
          edge || last ? EDGE_TOLERANCE * 2 ** halvings : INTERIOR_TOLERANCE,
        );
      }
    }
  }
}

function read(image: JpxImage): number[] {
  const output: number[] = [];
  const rows = image.rows(image.colors);
  for (let row = rows.next(); !row.done; row = rows.next()) output.push(...row.value);
  return output;
}

function sampled(ramp: Ramp, step: number, offset = 0): Ramp {
  return (x, y) => ramp(x * step + offset, y * step + offset);
}

describe('decodificación de JPEG 2000 a escala', () => {
  test.each([1, 2, 3])('descarta %i niveles leyendo las cabeceras de sus paquetes', (halvings) => {
    const step = 2 ** halvings;

    expectRamps(scaled(RAMP_LAYERS, halvings), halvings, [sampled(RED, step)]);
  });

  test.each([1, 2, 3])('descarta %i niveles en una imagen en color con baldosas', (halvings) => {
    const step = 2 ** halvings;

    expectRamps(
      scaled(RAMP_TILED_COLOR, halvings),
      halvings,
      [sampled(RED, step), sampled(GREEN, step), sampled(BLUE, step)],
      TILE_SIDE,
    );
  });

  test.each([1, 2, 3])('descarta %i niveles con la wavelet irreversible', (halvings) => {
    const step = 2 ** halvings;

    expectRamps(scaled(RAMP_IRREVERSIBLE, halvings), halvings, [
      sampled(RED, step),
      sampled(GREEN, step),
      sampled(BLUE, step),
    ]);
  });

  test.each([1, 2, 3])(
    'conserva la resolución de los componentes submuestreados a %i niveles',
    (halvings) => {
      const step = 2 ** halvings;

      expectRamps(scaled(RAMP_SUBSAMPLED, halvings), halvings, [
        sampled(RED, step),
        sampled(BLUE_CHROMA, step / 2),
        sampled(RED_CHROMA, step / 2),
      ]);
    },
  );

  test.each([1, 2, 3])(
    'promedia los componentes con menos de los %i niveles que se descartan',
    (halvings) => {
      const step = 2 ** halvings;
      const missing = (levels: number) => Math.max(0, halvings - levels);
      const average = (ramp: Ramp, levels: number) =>
        sampled(ramp, step, ((2 ** missing(levels) - 1) / 2) * 2 ** Math.min(halvings, levels));

      expectRamps(scaled(RAMP_COMPONENT_LEVELS, halvings), halvings, [
        sampled(RED, step),
        average(GREEN, 1),
        average(BLUE, 0),
      ]);
    },
  );

  test.each([1, 2, 3])('reduce por igual baldosas con distintos niveles a %i', (halvings) => {
    const step = 2 ** halvings;
    const image = scaled(RAMP_TILE_LEVELS, halvings);
    const half = image.width / 2;
    const shift = (2 ** Math.max(0, halvings - 1) - 1) / 2;
    const second: Ramp = (x, y) => RED(x * step + 2 * shift, y * step + 2 * shift);

    expectRamps(
      image,
      halvings,
      [(x, y) => (x < half ? sampled(RED, step)(x, y) : second(x, y))],
      TILE_SIDE,
    );
  });

  test('nunca reduce una imagen hasta dejarla sin píxeles', () => {
    const image = decodeJpx(fromBase64(RAMP_LAYERS), undefined, {
      target: { width: 0, height: 0, reduceFrom: 0 },
    });

    expect([image.width, image.height]).toEqual([WIDTH / 8, HEIGHT / 8]);
  });

  test('a tamaño natural y en imágenes corrientes entrega los mismos píxeles', () => {
    const full = decodeJpx(fromBase64(RAMP_LAYERS));
    const natural = decodeJpx(fromBase64(RAMP_LAYERS), undefined, {
      target: { width: WIDTH, height: HEIGHT, reduceFrom: 0 },
    });
    const ordinary = decodeJpx(fromBase64(RAMP_LAYERS), undefined, {
      target: { width: 4, height: 3 },
    });

    expect(read(natural)).toEqual(read(full));
    expect([ordinary.width, ordinary.height]).toEqual([WIDTH, HEIGHT]);
  });
});
