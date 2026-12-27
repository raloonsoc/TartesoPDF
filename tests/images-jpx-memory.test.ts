import { describe, expect, test } from 'bun:test';
import { ImageError } from '../src/images/image-error.ts';
import type { JpxBudget } from '../src/images/jpx-budget.ts';
import { decodeJpx } from '../src/images/jpx.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import { concatBytes, segment, uint } from './jpx-builder.ts';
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
