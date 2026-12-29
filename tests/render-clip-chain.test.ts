import { describe, expect, test } from 'bun:test';
import { availableParallelism } from 'node:os';
import { PathVerb } from '../src/raster/path.ts';
import { createTransparentSurface, paintsRow, type Surface } from '../src/raster/surface.ts';
import { type OpenOptions, openDocument } from '../src/render/open-document.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const SIDE = 1024;
const CHAIN = 3_000;
const NEEDS_CORES = availableParallelism() < 3;
const SHARED: OpenOptions = {
  parallel: {
    startAfterMilliseconds: 0,
    maxWorkers: 3,
    maxResidentBytes: Number.POSITIVE_INFINITY,
    startTimeoutMilliseconds: 20_000,
  },
};
const encoder = new TextEncoder();

function pageBytes(
  content: string,
  resources = '',
  extra: ReadonlyMap<number, PdfFixture> = new Map(),
): Uint8Array {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${SIDE} ${SIDE}] /Resources << ${resources} >> /Contents 4 0 R >>`,
    ],
    [4, { dictionary: '', data: encoder.encode(content) }],
    ...extra,
  ]);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function render(
  content: string,
  resources = '',
  extra: ReadonlyMap<number, PdfFixture> = new Map(),
) {
  const bytes = pageBytes(content, resources, extra);
  const result = openDocument(bytes, { parallel: false }).renderPage(0, SIDE);
  expect(result.problems).toEqual([]);
  return result.surface;
}

function diamond(x: number, y: number, radius: number): string {
  return `${x + radius} ${y} m ${x} ${y + radius} l ${x - radius} ${y} l ${x} ${y - radius} l h`;
}

function clips(length: number): string {
  let content = '';
  for (let index = 0; index < length; index++) {
    content += `${diamond(index % 2 === 0 ? 462 : 562, 512, 400)} W n `;
  }
  return content;
}

function chain(length: number): string {
  let content = '';
  for (let index = 0; index < length; index++) {
    content += `${diamond(index % 2 === 0 ? 462 : 562, 512, 400)} W n 0 0 ${SIDE} ${SIDE} re f `;
  }
  return content;
}

function redGreenBlue(surface: Surface, x: number, y: number): readonly number[] {
  const index = ((surface.height - 1 - y) * surface.width + x) * 4;
  return [...surface.pixels.subarray(index, index + 3)];
}

const RED = [255, 0, 0];
const GREEN = [0, 255, 0];
const BLUE = [0, 0, 255];
const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];

function quadrilateral(...points: number[]) {
  return {
    verbs: Uint8Array.of(
      PathVerb.move,
      PathVerb.line,
      PathVerb.line,
      PathVerb.line,
      PathVerb.close,
    ),
    points: Float64Array.from(points),
  };
}

describe('miles de recortes seguidos', () => {
  test('solo pintan dentro de la intersección de todos', () => {
    const surface = render(`${chain(CHAIN)}0 0 1 rg 0 0 ${SIDE} ${SIDE} re f`);

    expect(redGreenBlue(surface, 512, 512)).toEqual(BLUE);
    expect(redGreenBlue(surface, 512, 850)).toEqual(BLUE);
    expect(redGreenBlue(surface, 100, 512)).toEqual(BLACK);
    expect(redGreenBlue(surface, 512, 900)).toEqual(WHITE);
    expect(redGreenBlue(surface, 40, 40)).toEqual(WHITE);
  }, 30_000);

  test('cada capa conserva su color solo en lo que las siguientes dejan fuera', () => {
    const inner = `${diamond(562, 512, 400)} W n 0 0 1 rg 0 0 ${SIDE} ${SIDE} re f `;
    const surface = render(
      `1 0 0 rg ${diamond(462, 512, 400)} W n 0 0 ${SIDE} ${SIDE} re f ${inner}`,
    );

    expect(redGreenBlue(surface, 100, 512)).toEqual(RED);
    expect(redGreenBlue(surface, 512, 512)).toEqual(BLUE);
    expect(redGreenBlue(surface, 940, 512)).toEqual(WHITE);
  });

  test('lo que se dibuja entre dos capas queda encima de la anterior', () => {
    const surface = render(
      `${diamond(512, 512, 400)} W n 1 0 0 rg 0 0 ${SIDE} ${SIDE} re f ` +
        `0 1 0 RG 20 w 112 512 m 912 512 l S ` +
        `${diamond(512, 512, 100)} W n 0 0 1 rg 0 0 ${SIDE} ${SIDE} re f ` +
        `0 g 500 500 24 24 re f`,
    );

    expect(redGreenBlue(surface, 512, 700)).toEqual(RED);
    expect(redGreenBlue(surface, 200, 512)).toEqual(GREEN);
    expect(redGreenBlue(surface, 560, 540)).toEqual(BLUE);
    expect(redGreenBlue(surface, 512, 512)).toEqual(BLACK);
  });

  test('Q devuelve intacto el recorte que había al hacer q', () => {
    const outer = `${diamond(512, 512, 400)} W n `;
    const paint = `0 g 0 0 ${SIDE} ${SIDE} re f`;
    const expected = render(
      `${outer}${diamond(512, 512, 400)} W n 1 1 1 rg 0 0 ${SIDE} ${SIDE} re f ${paint}`,
    );
    const nested = `q ${clips(200)}q ${diamond(512, 512, 50)} W n Q ${clips(200)}Q `;

    const surface = render(
      `${outer}${diamond(512, 512, 400)} W n ${nested}1 1 1 rg 0 0 ${SIDE} ${SIDE} re f ${paint}`,
    );

    expect(surface.pixels).toEqual(expected.pixels);
  });

  test('un formulario y un grupo de transparencia no alteran el recorte de la página', () => {
    const outer = `${diamond(512, 512, 400)} W n ${diamond(512, 512, 400)} W n `;
    const paint = `0 g 0 0 ${SIDE} ${SIDE} re f`;
    const narrow = encoder.encode(
      `${diamond(512, 512, 100)} W n 1 0 0 rg 0 0 ${SIDE} ${SIDE} re f`,
    );
    const form = `/Type /XObject /Subtype /Form /BBox [0 0 ${SIDE} ${SIDE}]`;
    const extra = new Map<number, PdfFixture>([
      [5, { dictionary: form, data: narrow }],
      [6, { dictionary: `${form} /Group << /S /Transparency >>`, data: narrow }],
    ]);
    const expected = render(`${outer}${paint}`);

    const surface = render(
      `${outer}/F Do /G Do ${paint}`,
      '/XObject << /F 5 0 R /G 6 0 R >>',
      extra,
    );

    expect(surface.pixels).toEqual(expected.pixels);
  });

  test('una cadena dentro de un grupo de transparencia se compone igual que fuera', () => {
    const body = `${diamond(512, 512, 400)} W n 1 0 0 rg 0 0 ${SIDE} ${SIDE} re f ${diamond(512, 512, 200)} W n 0 0 1 rg 0 0 ${SIDE} ${SIDE} re f `;
    const form = `/Type /XObject /Subtype /Form /BBox [0 0 ${SIDE} ${SIDE}] /Group << /S /Transparency >>`;
    const expected = render(body);

    const surface = render(
      '/F Do',
      '/XObject << /F 5 0 R >>',
      new Map<number, PdfFixture>([[5, { dictionary: form, data: encoder.encode(body) }]]),
    );

    expect(redGreenBlue(surface, 512, 512)).toEqual(BLUE);
    expect(redGreenBlue(surface, 512, 812)).toEqual(RED);
    expect(surface.pixels).toEqual(expected.pixels);
  });
});

const RECTANGLE = `0 0 ${SIDE} ${SIDE} re f`;
const PENDING = `${diamond(512, 512, 400)} W n 1 0 0 rg ${RECTANGLE} `;
const GROUP = `/Type /XObject /Subtype /Form /BBox [0 0 ${SIDE} ${SIDE}] /Group << /S /Transparency >>`;

function form(dictionary: string, content: string): PdfFixture {
  return { dictionary, data: encoder.encode(content) };
}

describe('el relleno aplazado se entrega siempre', () => {
  test('antes de una imagen, un sombreado y un grupo dibujados encima', () => {
    const image = 'q 100 0 0 100 200 462 cm BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID 00FF00> EI Q ';
    const surface = render(
      `${PENDING}${image}q 462 462 100 100 re W n /S sh Q /G Do`,
      '/Shading << /S 6 0 R >> /XObject << /G 5 0 R >>',
      new Map<number, PdfFixture>([
        [5, form(GROUP, '0 g 700 500 24 24 re f')],
        [
          6,
          '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 1 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [0 0 1] /C1 [0 0 1] /N 1 >> >>',
        ],
      ]),
    );

    expect(redGreenBlue(surface, 250, 512)).toEqual(GREEN);
    expect(redGreenBlue(surface, 512, 512)).toEqual(BLUE);
    expect(redGreenBlue(surface, 712, 512)).toEqual(BLACK);
    expect(redGreenBlue(surface, 512, 800)).toEqual(RED);
  });

  test('cuando un operador falla a continuación', () => {
    const bytes = pageBytes(`${PENDING}/Nada Do`);

    const result = openDocument(bytes, { parallel: false }).renderPage(0, SIDE);

    expect(result.problems).not.toEqual([]);
    expect(redGreenBlue(result.surface, 512, 512)).toEqual(RED);
  });

  test('cuando el presupuesto deja la página a medias', () => {
    const bytes = pageBytes(`${PENDING}${'-9 -9 1 1 re f '.repeat(100_000)}`);

    const result = openDocument(bytes, { parallel: false, page: { maxWork: 2 ** 23 } }).renderPage(
      0,
      SIDE,
    );

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
    expect(redGreenBlue(result.surface, 512, 512)).toEqual(RED);
  });

  test('al terminar la celda de un patrón', () => {
    const surface = render(
      `/Pattern cs /P scn ${RECTANGLE}`,
      '/Pattern << /P 5 0 R >>',
      new Map<number, PdfFixture>([
        [
          5,
          form(
            `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${SIDE} ${SIDE}] /XStep ${SIDE} /YStep ${SIDE} /Resources << >>`,
            PENDING,
          ),
        ],
      ]),
    );

    expect(redGreenBlue(surface, 512, 512)).toEqual(RED);
    expect(redGreenBlue(surface, 40, 40)).toEqual(WHITE);
  });

  test('al terminar una máscara suave', () => {
    const surface = render(
      `/M gs 0 0 1 rg ${RECTANGLE}`,
      '/ExtGState << /M << /SMask << /S /Luminosity /G 5 0 R >> >> >>',
      new Map<number, PdfFixture>([
        [
          5,
          form(
            `${GROUP.replace('/Transparency', '/Transparency /CS /DeviceGray')}`,
            `${diamond(512, 512, 400)} W n 1 g ${RECTANGLE}`,
          ),
        ],
      ]),
    );

    expect(redGreenBlue(surface, 512, 512)).toEqual(BLUE);
    expect(redGreenBlue(surface, 40, 40)).toEqual(WHITE);
  });
});

describe('cadena de recortes repartida entre varios hilos', () => {
  test.skipIf(NEEDS_CORES)(
    'dibuja lo mismo que con uno solo',
    () => {
      const layers = `${chain(60)}0 1 0 RG 30 w 112 300 m 912 700 l S /G Do /M gs ${chain(60)}`;
      const bytes = pageBytes(
        `q ${layers} Q q /Half gs ${chain(40)}Q ${diamond(512, 512, 300)} W n ${diamond(500, 500, 300)} W n 0 0 1 rg ${RECTANGLE}`,
        '/ExtGState << /Half << /ca 0.3 >> /M << /SMask << /S /Luminosity /G 6 0 R >> >> >> /XObject << /G 5 0 R >>',
        new Map<number, PdfFixture>([
          [5, form(GROUP, `0.5 g ${chain(50)}`)],
          [6, form(GROUP, `${diamond(512, 512, 350)} W n 0.8 g ${RECTANGLE}`)],
        ]),
      );

      const alone = openDocument(bytes, { parallel: false }).renderPage(0, SIDE);
      const shared = openDocument(bytes, SHARED).renderPage(0, SIDE);

      expect(shared.workers).toBeGreaterThan(0);
      expect(shared.problems).toEqual(alone.problems);
      expect(shared.surface.pixels).toEqual(alone.surface.pixels);
    },
    30_000,
  );

  test('cobra lo mismo pinte las filas que pinte', () => {
    const spent = (surface: Surface) => {
      let work = 0;
      const target = createRasterTarget(surface, (units) => {
        work += units;
      });
      const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
      for (let index = 0; index < 50; index++) {
        target.clipPath?.(
          quadrilateral(32 + (index % 2), 2, 62, 32, 32, 62, 2, 32),
          'nonzero',
          identity,
        );
        target.fillPath?.(quadrilateral(0, 0, 64, 0, 64, 64, 0, 64), 'nonzero', identity, {
          red: index,
          green: 0,
          blue: 0,
        });
      }
      target.finish();
      return work;
    };
    const whole = createTransparentSurface(64, 64);
    const striped = {
      ...createTransparentSurface(64, 64),
      stripes: { index: 1, count: 3, offset: 0 },
    };

    expect(spent(striped)).toBe(spent(whole));
    for (let row = 0; row < 64; row++) {
      const expected = paintsRow(striped, row) ? whole.pixels : new Uint8ClampedArray(64 * 64 * 4);
      expect(striped.pixels.subarray(row * 256, (row + 1) * 256)).toEqual(
        expected.subarray(row * 256, (row + 1) * 256),
      );
    }
  });
});

describe('presupuesto agotado', () => {
  test('lo pintado bajo un recorte se conserva aunque ya no quede presupuesto', () => {
    const surface = createTransparentSurface(64, 64);
    let exhausted = false;
    const target = createRasterTarget(surface, () => {
      if (exhausted) throw new Error('agotado');
    });
    const identity = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    target.clipPath?.(quadrilateral(32, 2, 62, 32, 32, 62, 2, 32), 'nonzero', identity);
    target.fillPath?.(quadrilateral(0, 0, 64, 0, 64, 64, 0, 64), 'nonzero', identity, {
      red: 255,
      green: 0,
      blue: 0,
    });
    exhausted = true;

    target.finish();

    expect([...surface.pixels.subarray((32 * 64 + 32) * 4, (32 * 64 + 32) * 4 + 4)]).toEqual([
      255, 0, 0, 255,
    ]);
  });
});
