import { describe, expect, test } from 'bun:test';
import { PathVerb } from '../src/raster/path.ts';
import { createTransparentSurface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const IDENTITY = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];
const WHOLE_PAGE = '0 0 m 64 0 l 64 64 l 32 64 l 0 64 l h W n ';
const encoder = new TextEncoder();

function render(
  side: number,
  content: string,
  resources = '',
  extra: ReadonlyMap<number, PdfFixture> = new Map(),
) {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${side} ${side}] /Resources << ${resources} >> /Contents 4 0 R >>`,
    ],
    [4, { dictionary: '', data: encoder.encode(content) }],
    ...extra,
  ]);
  const bytes = buildClassicPdf(objects, '/Root 1 0 R');
  return openDocument(bytes, { parallel: false }).renderPage(0, side);
}

function pixel(
  { width, pixels }: { readonly width: number; readonly pixels: Uint8ClampedArray },
  x: number,
  row: number,
): readonly number[] {
  const index = (row * width + x) * 4;
  return [...pixels.subarray(index, index + 3)];
}

function polygon(...rings: (readonly (readonly [number, number])[])[]) {
  const verbs: number[] = [];
  const points: number[] = [];
  for (const ring of rings) {
    for (const [index, [x, y]] of ring.entries()) {
      verbs.push(index === 0 ? PathVerb.move : PathVerb.line);
      points.push(x, y);
    }
    verbs.push(PathVerb.close);
  }
  return { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
}

function square(side: number) {
  return polygon([
    [0, 0],
    [side, 0],
    [side, side],
    [0, side],
  ]);
}

describe('propiedad de las máscaras de recorte', () => {
  test('estrechar dentro de una máscara suave no altera la máscara que la caché comparte', () => {
    const { surface, problems } = render(
      64,
      '.5 0 63 64 re W n q /M gs Q 0 g 0 0 64 64 re f',
      '/ExtGState << /M << /SMask << /S /Alpha /G 5 0 R >> >> >>',
      new Map<number, PdfFixture>([
        [
          5,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [.5 0 63.5 64] /Group << /S /Transparency >>',
            data: encoder.encode('0 0 m 64 0 l 0 64 l h W n'),
          },
        ],
      ]),
    );

    expect(problems).toEqual([]);
    expect(pixel(surface, 55, 10)).toEqual(BLACK);
  });
});

describe('filas que un recorte deja vacías', () => {
  const clips = '.5 0 63 64 re W n 0 0 64 10 re 0 54 64 10 re 75 15 15 30 re W n';

  test.each([
    ['con el relleno aplazado', '0 g 0 0 64 64 re f'],
    ['con el relleno general', '0 g 25 25 12 12 re f'],
  ])('no se pintan %s', (_, fill) => {
    const { surface, problems } = render(64, `${clips} ${fill}`);

    expect(problems).toEqual([]);
    expect(pixel(surface, 30, 32)).toEqual(WHITE);
  });
});

describe('regla par-impar en cadenas largas', () => {
  const full = WHOLE_PAGE.repeat(31);

  test('dos contornos idénticos se anulan', () => {
    const { surface } = render(
      64,
      `.5 0 63 64 re W n ${full}10.5 0 20 64 re 10.5 0 20 64 re W* n 0 g 0 0 64 64 re f`,
    );

    expect(pixel(surface, 10, 32)).toEqual(WHITE);
  });

  test.each([
    ['W', BLACK],
    ['W*', WHITE],
  ])('una fila rodeada por dos contornos se resuelve con %s', (operator, color) => {
    const { surface } = render(
      64,
      `.5 0 63 64 re W n -20 -5 100 74 re -10 -2 84 68 re ${operator} n 0 g 0 0 64 64 re f`,
    );

    expect(pixel(surface, 32, 32)).toEqual(color);
  });
});

describe('bordes repetidos', () => {
  test('dos mitades de un píxel valen lo mismo con recortes de página completa en medio', () => {
    const paint = '1 0 0 rg 0 0 64 64 re f';
    const left = '0 0 m 32.5 0 l 32.5 64 l 0 64 l 0 32 l h W n ';
    const right = '32.5 0 m 64 0 l 64 64 l 32.5 64 l 32.5 32 l h W n ';
    const near = render(64, `${left}${right}${paint}`);
    const far = render(64, `${left}${WHOLE_PAGE.repeat(40)}${right}${paint}`);

    expect(far.surface.pixels).toEqual(near.surface.pixels);
  });
});

describe('memoria de los recortes', () => {
  test('lo que la caché conserva cuenta aunque Q haya cerrado su estado', () => {
    const clip = '.5 0 1023 1024 re W n ';
    const nested = `q ${clip}Q ${`q ${clip}`.repeat(65)}${'Q '.repeat(65)}`;
    const { problems } = render(1024, `512 0 m 1024 512 l 512 1024 l 0 512 l h W n ${nested}`);

    expect(problems.join()).toContain('presupuesto de memoria de recortes');
  });

  test('los recortes rectangulares anidados no agotan la memoria', () => {
    const { problems } = render(1024, `${'q .5 0 1023 1024 re W n '.repeat(65)}${'Q '.repeat(65)}`);

    expect(problems).toEqual([]);
  });

  test('una máscara descartada devuelve lo que reservó', () => {
    const clip = '0 0 m 1024 0 l 1024 1024 l 512 1024 l 0 1024 l h W n ';
    const { problems } = render(1024, clip.repeat(65));

    expect(problems).toEqual([]);
  });
});

describe('cobro de un recorte grande', () => {
  const diamond = polygon([
    [128, 0],
    [256, 128],
    [128, 256],
    [0, 128],
  ]);
  const ring: readonly (readonly [number, number])[] = [
    [10.5, 10.5],
    [240.5, 10.5],
    [240.5, 240.5],
    [10.5, 240.5],
  ];
  const crowded = polygon(...Array.from({ length: 1100 }, () => ring));
  const red = { red: 255, green: 0, blue: 0 };

  test('se cobra por partes', () => {
    let largest = 0;
    const target = createRasterTarget(createTransparentSurface(256, 256), (units) => {
      largest = Math.max(largest, units);
    });
    target.clipPath?.(diamond, 'nonzero', IDENTITY);
    largest = 0;

    target.clipPath?.(crowded, 'nonzero', IDENTITY);

    expect(largest).toBeLessThanOrEqual(2 * 65_536);
  });

  test('interrumpido a mitad no deja pintar nada', () => {
    const surface = createTransparentSurface(256, 256);
    let allowed = Number.POSITIVE_INFINITY;
    const target = createRasterTarget(surface, (units) => {
      allowed -= units;
      if (allowed < 0) throw new Error('agotado');
    });
    target.clipPath?.(diamond, 'nonzero', IDENTITY);
    allowed = 200_000;

    expect(() => target.clipPath?.(crowded, 'nonzero', IDENTITY)).toThrow('agotado');
    allowed = Number.POSITIVE_INFINITY;
    target.fillPath?.(square(256), 'nonzero', IDENTITY, red);
    target.finish();

    expect(surface.pixels.every((value) => value === 0)).toBe(true);
  });
});
