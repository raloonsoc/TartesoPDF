import { describe, expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import { decodeJpx, type JpxImage } from '../src/images/jpx.ts';
import { createJpxBudget, JpxMemoryError } from '../src/images/jpx-budget.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import { buildFlatJpx } from './jpx-flat.ts';
import {
  OFFSET_SUBSAMPLED,
  RAMP_COMPONENT_LEVELS,
  RAMP_HALF_WIDTH_CHROMA,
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
const TIMEOUT_MILLISECONDS = 30_000;

type Ramp = (x: number, y: number) => number;

const RED: Ramp = (x, y) => 2 * x + 2 * y + 10;
const GREEN: Ramp = (x, y) => 2 * x + y + 20;
const BLUE: Ramp = (x, y) => x + 2 * y + 30;
const BLUE_CHROMA: Ramp = (x, y) => 4 * x + 2 * y + 10;
const RED_CHROMA: Ramp = (x, y) => 2 * x + 4 * y + 20;

function decodeWithin(data: Uint8Array, capacity: number): JpxImage | undefined {
  const budget = createJpxBudget();
  budget.retained = capacity;
  try {
    return decodeJpx(data, undefined, { budget, reducible: true });
  } catch (error) {
    if (error instanceof JpxMemoryError) return undefined;
    throw error;
  }
}

function reducedWithin(fixture: string, side: number): JpxImage {
  const data = fromBase64(fixture);
  let low = 0;
  let high = createJpxBudget().retained;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    const image = decodeWithin(data, middle);
    if (image !== undefined && scaleOf(image) <= side) high = middle;
    else low = middle;
  }
  const image = decodeWithin(data, high);
  if (image === undefined) throw new Error('no cabe con ningún presupuesto');
  return image;
}

function scaleOf({ sourceWidth, extent }: JpxImage): number {
  return extent === undefined ? 1 : Math.round(sourceWidth / extent.width);
}

function scaled(fixture: string, halvings: number): JpxImage {
  return reducedWithin(fixture, 2 ** halvings);
}

function expectRamps(
  image: JpxImage,
  halvings: number,
  ramps: readonly Ramp[],
  tileSide = Math.max(WIDTH, HEIGHT),
): void {
  const tile = tileSide / 2 ** halvings;
  const width = WIDTH / 2 ** halvings;
  const height = HEIGHT / 2 ** halvings;
  expect(image.problem).toBeUndefined();
  expect([image.extent?.width, image.extent?.height]).toEqual([width, height]);
  const rows = image.rows(image.colors);
  for (let y = 0; y < height; y++) {
    const next = rows.next();
    if (next.done) throw new Error('faltan filas');
    for (let x = 0; x < width; x++) {
      const edge = [x, y].some((at) => at % tile === 0 || at % tile === tile - 1);
      const last = x === width - 1 || y === height - 1;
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

function sampled(ramp: Ramp, step: number): Ramp {
  return (x, y) => ramp(x * step, y * step);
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

      expectRamps(scaled(RAMP_COMPONENT_LEVELS, halvings), halvings, [
        sampled(RED, step),
        sampled(GREEN, step),
        sampled(BLUE, step),
      ]);
    },
  );

  test.each([1, 2, 3])('reduce por igual baldosas con distintos niveles a %i', (halvings) => {
    const step = 2 ** halvings;

    expectRamps(scaled(RAMP_TILE_LEVELS, halvings), halvings, [sampled(RED, step)], TILE_SIDE);
  });

  test.each([1, 2, 3])('sitúa la banda LL en las posiciones de la rejilla a %i', (halvings) => {
    const step = 2 ** halvings;

    const image = scaled(RAMP_LAYERS, halvings);

    expect(image.extent?.left).toBeCloseTo((step - 1) / (2 * step), 10);
    expect(image.extent?.top).toBeCloseTo((step - 1) / (2 * step), 10);
  });

  test.each([1, 2])(
    'no reduce el eje ya submuestreado de un croma 4:2:2 al descartar %i niveles',
    (halvings) => {
      const step = 2 ** halvings;
      const chroma =
        (ramp: Ramp): Ramp =>
        (x, y) =>
          ramp((x * step) / 2, y * step);

      expectRamps(scaled(RAMP_HALF_WIDTH_CHROMA, halvings), halvings, [
        sampled(RED, step),
        chroma((x, y) => 4 * x + y + 10),
        chroma((x, y) => 2 * x + 2 * y + 20),
      ]);
    },
  );

  test('conserva una muestra por componente con submuestreo y origen desplazado', () => {
    const image = reducedWithin(OFFSET_SUBSAMPLED, 1024);

    expect(read(image).slice(0, 3)).toEqual([200, 40, 90]);
  });

  test('nunca reduce una imagen hasta dejarla sin niveles', () => {
    const image = reducedWithin(RAMP_LAYERS, 1024);

    expect(image.extent?.width).toBe(WIDTH / 8);
  });

  test(
    'una imagen reducida no ocupa más de la mitad del presupuesto de memoria',
    () => {
      const budget = createJpxBudget();
      const capacity = budget.retained;
      const data = buildFlatJpx({ width: 12_608, height: 16_806, components: 3, levels: 5 });

      const image = decodeJpx(data, undefined, { budget, reducible: true });

      expect(scaleOf(image)).toBe(4);
      expect(capacity - budget.retained).toBeLessThanOrEqual(capacity / 2);
    },
    TIMEOUT_MILLISECONDS,
  );

  test(
    'en el último nivel usa todo el presupuesto antes que perder la imagen',
    () => {
      const budget = createJpxBudget();
      const data = buildFlatJpx({ width: 11_400, height: 14_400, components: 3, levels: 1 });

      expect(scaleOf(decodeJpx(data, undefined, { budget, reducible: true }))).toBe(2);
    },
    TIMEOUT_MILLISECONDS,
  );

  function chargedWithin(fixture: string, work: number): { charged: number; decoded: boolean } {
    let charged = 0;
    const budget = { ...createJpxBudget((units) => (charged += units)), work };
    try {
      decodeJpx(fromBase64(fixture), undefined, { budget, reducible: true });
      return { charged, decoded: true };
    } catch (error) {
      if (!(error instanceof ImageError)) throw error;
      return { charged, decoded: false };
    }
  }

  test('los reintentos no multiplican el trabajo por el número de niveles', () => {
    const attempts = Array.from({ length: 400 }, (_, index) => 25 * (index + 1)).map((work) => ({
      work,
      ...chargedWithin(RAMP_LAYERS, work),
    }));
    const failed = attempts.filter(({ decoded }) => !decoded);

    expect(failed.length).toBeGreaterThan(0);
    expect(failed.filter(({ charged, work }) => charged > 3 * work)).toEqual([]);
  });

  test('si cabe entera entrega los mismos píxeles que sin permiso para reducir', () => {
    const data = fromBase64(RAMP_LAYERS);

    const whole = decodeJpx(data, undefined, { reducible: true });

    expect(whole.extent).toBeUndefined();
    expect(read(whole)).toEqual(read(decodeJpx(data)));
  });
});
