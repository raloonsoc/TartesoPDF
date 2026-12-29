import { describe, expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import type { JpxBudget } from '../src/images/jpx-budget.ts';
import type { TileComponent } from '../src/images/jpx-geometry.ts';
import { openJpxModule } from '../src/images/jpx-module.ts';
import { planeTile } from '../src/images/jpx-plane.ts';
import { visitPackets } from '../src/images/jpx-progression.ts';
import { createTagTree } from '../src/images/jpx-tag-tree.ts';
import { createScratch, decodeComponent } from '../src/images/jpx-tile-component.ts';
import { decodeJpx } from '../src/images/jpx.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import { box, concatBytes, enumeratedColor, jp2, segment, uint } from './jpx-builder.ts';
import { BYPASS, RESET, TERMINATE_ALL } from './jpx-fixtures.ts';

const MEBIBYTE = 1024 * 1024;

function budgetOf(capacity: number): { budget: JpxBudget; used: () => number } {
  let retained = capacity;
  let lowest = capacity;
  const budget: JpxBudget = {
    work: 2 ** 33,
    chargeWork: undefined,
    get retained() {
      return retained;
    },
    set retained(value) {
      retained = value;
      lowest = Math.min(lowest, value);
    },
  };
  return { budget, used: () => capacity - lowest };
}

function codestream(side: number, tile: number, parts: readonly Uint8Array[]): Uint8Array {
  return concatBytes(
    [0xff, 0x4f],
    segment(
      0x51,
      uint(0, 2),
      uint(side, 4),
      uint(side, 4),
      uint(0, 8),
      uint(tile, 4),
      uint(tile, 4),
      uint(0, 8),
      uint(1, 2),
      [7, 1, 1],
    ),
    segment(0x52, [0, 0, 0, 1, 0], [0, 4, 4, 0, 1]),
    segment(0x5c, [0x40, 0x40]),
    ...parts,
    [0xff, 0xd9],
  );
}

function tilePart(index: number, header: Uint8Array = new Uint8Array(), body: number[] = []) {
  return concatBytes(
    segment(0x90, uint(index, 2), uint(14 + header.length + body.length, 4), [0, 1]),
    header,
    [0xff, 0x93],
    body,
  );
}

function usage(data: Uint8Array): number {
  const { budget, used } = budgetOf(64 * MEBIBYTE);
  decodeJpx(data, undefined, { budget });
  return used();
}

const HEAVY_HEADERS = [
  ['POC', segment(0x5f, ...new Array<number[]>(4096).fill([0, 0, 0, 1, 1, 1, 0]))],
  ['QCC', concatBytes(...new Array<Uint8Array>(64).fill(segment(0x5d, [0, 0x40, 0x40])))],
  ['QCD', concatBytes(...new Array<Uint8Array>(64).fill(segment(0x5c, [0x40, 0x40])))],
  ['COC', concatBytes(...new Array<Uint8Array>(64).fill(segment(0x53, [0, 0, 0, 4, 4, 0, 1])))],
  [
    'COD',
    concatBytes(...new Array<Uint8Array>(64).fill(segment(0x52, [0, 0, 0, 1, 0, 0, 4, 4, 0, 1]))),
  ],
] as const;

describe('memoria de JPEG 2000', () => {
  test.each(HEAVY_HEADERS)('cobra los marcadores %s de cada baldosa', (_name, header) => {
    const parts = Array.from({ length: 64 }, (_, index) => tilePart(index, header));
    const bare = Array.from({ length: 64 }, (_, index) => tilePart(index));

    expect(usage(codestream(64, 8, parts))).toBeGreaterThan(
      usage(codestream(64, 8, bare)) + 64 * 64 * 64,
    );
    const { budget } = budgetOf(MEBIBYTE / 8);
    expect(() => decodeJpx(codestream(64, 8, parts), undefined, { budget })).toThrow(ImageError);
  });

  test('rechaza los coeficientes que no caben', () => {
    const { budget } = budgetOf(usage(fromBase64(BYPASS)) - 1);

    expect(() => decodeJpx(fromBase64(BYPASS), undefined, { budget })).toThrow(ImageError);
  });

  test('cobra cada parte de baldosa', () => {
    const many = Array.from({ length: 1000 }, () => tilePart(0));

    expect(usage(codestream(8, 8, many)) - usage(codestream(8, 8, [tilePart(0)]))).toBeGreaterThan(
      999 * 100,
    );
  });

  test('cobra los segmentos además de sus trozos', () => {
    const terminated = usage(fromBase64(TERMINATE_ALL));
    const whole = usage(fromBase64(RESET));

    expect(terminated - whole).toBeGreaterThan(80 * 200);
  });

  test('no reserva planos ni coeficientes para una imagen sin datos', () => {
    const data = codestream(24_500, 2048, [tilePart(0, new Uint8Array(), [0])]);
    const { budget, used } = budgetOf(64 * MEBIBYTE);

    const image = decodeJpx(data, undefined, { budget });
    const rows = image.rows(image.colors);
    const first = rows.next().value;

    expect(used()).toBeLessThan(32 * MEBIBYTE);
    expect(image.problem).toBeDefined();
    expect(first?.[0]).toBe(128);
    expect(first?.[24_499]).toBe(128);
  });

  test('dos decodificaciones comparten el mismo presupuesto', () => {
    const { budget } = budgetOf(64 * MEBIBYTE);

    decodeJpx(fromBase64(BYPASS), undefined, { budget });
    const afterFirst = budget.retained;
    decodeJpx(fromBase64(BYPASS), undefined, { budget });

    expect(afterFirst).toBeLessThan(64 * MEBIBYTE);
    expect(budget.retained).toBeLessThan(afterFirst);
  });

  test('entrega las filas en un mismo búfer', () => {
    const image = decodeJpx(fromBase64(BYPASS));
    const rows = image.rows(image.colors);

    expect(rows.next().value).toBe(rows.next().value);
  });
});

function packed(marker: number): Uint8Array {
  const data = new Uint8Array(60_000);
  return concatBytes(segment(marker, [0], data), segment(marker, [1], data));
}

function chunkedComponent(): TileComponent {
  const area = { x0: 0, y0: 0, x1: 64, y1: 64 };
  const chunks = [0, 1, 2].map(() => new Uint8Array(40_000));
  const block = {
    ...area,
    passes: 1,
    zeroPlanes: 0,
    lengthBits: 3,
    segments: [{ passes: 1, capacity: 100, chunks }],
  };
  const band = { ...area, orientation: 0, exponent: 8, mantissa: 0 };
  const trees = { inclusion: createTagTree(1, 1), zeros: createTagTree(1, 1) };
  const precinct = {
    component: 0,
    resolution: 0,
    index: 0,
    x: 0,
    y: 0,
    nextLayer: 0,
    bands: [{ band, blocksWide: 1, blocks: [block], ...trees }],
  };
  return {
    ...area,
    shift: 0,
    style: {
      levels: 0,
      blockWidth: 6,
      blockHeight: 6,
      blockStyle: 0,
      reversible: true,
      precincts: undefined,
    },
    quantization: {
      derived: false,
      guardBits: 2,
      exponents: Uint8Array.of(8),
      mantissas: Uint16Array.of(0),
    },
    resolutions: [{ ...area, bands: [band], precincts: [precinct] }],
  };
}

describe('reservas de JPEG 2000 que dependen del fichero', () => {
  test.each([
    ['PPT', codestream(8, 8, [tilePart(0, packed(0x61))])],
    ['PPM', codestream(8, 8, [packed(0x60), tilePart(0)])],
  ])('cobra las cabeceras %s antes de juntarlas', (_name, data) => {
    const { budget } = budgetOf(8192);

    expect(() => decodeJpx(data, undefined, { budget })).toThrow(ImageError);
  });

  test('cobra los trozos de un segmento antes de juntarlos', () => {
    const { budget } = budgetOf(64 * 1024);
    const scratch = createScratch(budget);
    const module = openJpxModule(4096);
    const full = module.reserve(4096, true);
    const half = module.reserve(0, true);
    const decode = () => decodeComponent(scratch, module, chunkedComponent(), 8, full, half);

    expect(decode).toThrow(ImageError);
  });

  test('cobra la paleta antes de reservarla', () => {
    const columns = 32;
    const palette = box(
      'pclr',
      uint(1024, 2),
      [columns],
      new Array<number>(columns).fill(15),
      new Uint8Array(1024 * columns * 2),
    );
    const data = jp2(fromBase64(BYPASS), enumeratedColor(17), palette);
    const { budget } = budgetOf(32 * 1024);

    expect(() => decodeJpx(data, undefined, { budget })).toThrow(ImageError);
  });

  test('cobra el objeto de cada baldosa de un plano además de sus muestras', () => {
    const { budget, used } = budgetOf(MEBIBYTE);
    const area = { x0: 0, y0: 0, x1: 1, y1: 1 };
    const grid = {
      ...area,
      tileX: 0,
      tileY: 0,
      tileWidth: 1,
      tileHeight: 1,
      tilesWide: 1,
      tilesHigh: 1,
      components: [],
    };

    const steps = { xStep: 1, yStep: 1, halvingsX: 0, halvingsY: 0, gridScale: 1 };

    planeTile({ ...area, ...steps, depth: 8, grid, tiles: new Map() }, 0, area, budget);

    expect(used()).toBeGreaterThan(128);
  });

  test('cobra la lista de precintos de cada progresión', () => {
    const precincts = Array.from({ length: 1000 }, (_, index) => ({
      component: 0,
      resolution: 0,
      index,
      x: 0,
      y: 0,
      nextLayer: 0,
      bands: [],
    }));
    const tile = { x0: 0, y0: 0, x1: 1, y1: 1, components: [], precincts };
    const progression = {
      resolutionStart: 0,
      componentStart: 0,
      layerEnd: 1,
      resolutionEnd: 33,
      componentEnd: 1,
      order: 0,
    };
    const { budget } = budgetOf(4000);

    expect(() => visitPackets(tile, [progression], 1, budget, () => false)).toThrow(ImageError);
  });

  test('cobra los búferes de fila según el ancho', () => {
    const narrow = usage(codestream(2048, 2048, [tilePart(0, new Uint8Array(), [0])]));
    const wide = usage(codestream(24_500, 2048, [tilePart(0, new Uint8Array(), [0])]));

    expect(wide - narrow).toBeGreaterThanOrEqual((24_500 - 2048) * 8);
  });
});
