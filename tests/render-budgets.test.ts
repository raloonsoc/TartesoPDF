import { afterAll, expect, spyOn, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import type { PageLimits } from '../src/cos/budget.ts';
import { CosDocument } from '../src/cos/document.ts';
import { openDocument } from '../src/render/open-document.ts';
import type { RenderPageResult } from '../src/render/render-page.ts';
import { runEngine } from './engine-run.ts';
import { encodeAscii85, encodeLzw } from './filter-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import { buildTextPdf, type EmbeddedFontSpec, EMPTY_GLYPH, SQUARE_GLYPH } from './text-fixtures.ts';

const MAX_SECONDS = 10;
const MAX_RESIDENT_BYTES = 256 * 1024 * 1024;
const MAX_ACCUMULATED_BYTES = 384 * 1024 * 1024;
const BOMB_BYTES = 512 * 1024 * 1024;
const LONG_SIDE = 100;
const THUMBNAIL_SIDE = 10;
const FIRST_SQUARE = '1 0 0 rg 0 90 10 10 re f ';

const encoder = new TextEncoder();

const TEXT_FONT: EmbeddedFontSpec = {
  name: 'BudgetFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH],
  advances: [500, 900],
  cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 1]] }],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 65: 500 },
};
const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-budget-'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function stream(content: string, dictionary = ''): PdfFixture {
  return { dictionary, data: encoder.encode(content) };
}

function form(content: string, resources = '<< >>', extra = ''): PdfFixture {
  return stream(
    content,
    `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources ${resources} ${extra}`,
  );
}

function buildPages(
  contents: readonly string[],
  resources = '<< >>',
  extraObjects: readonly (readonly [number, PdfFixture])[] = [],
): Uint8Array {
  const kids = contents.map((_content, index) => `${100 + index} 0 R`).join(' ');
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, `<< /Type /Pages /Kids [${kids}] /Count ${contents.length} >>`],
    ...extraObjects,
  ]);
  contents.forEach((content, index) => {
    objects.set(
      100 + index,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources ${resources} /Contents ${200 + index} 0 R >>`,
    );
    objects.set(200 + index, stream(content));
  });
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function renderFirst(bytes: Uint8Array, page: PageLimits): RenderPageResult {
  return openDocument(bytes, { page }).renderPage(0, LONG_SIDE);
}

function redAt(result: RenderPageResult, x: number, y: number): number[] {
  const offset = (y * result.surface.width + x) * 4;
  return [...result.surface.pixels.subarray(offset, offset + 3)];
}

function expectFirstSquare(result: RenderPageResult): void {
  expect(redAt(result, 5, 5)).toEqual([255, 0, 0]);
}

function runFirstPage(name: string, bytes: Uint8Array) {
  return runEngine({
    directory,
    name,
    bytes,
    longSide: LONG_SIDE,
    page: 1,
    maxSeconds: MAX_SECONDS,
  });
}

const LAST_SQUARE = new TextEncoder().encode(' 1 0 0 rg 0 0 10 10 re f');

function withLastSquare(content: Uint8Array): Uint8Array {
  content.set(LAST_SQUARE, content.length - LAST_SQUARE.length);
  return content;
}

function lastSquarePixel(name: string): number[] {
  const ppm = readFileSync(join(directory, `${name}_p1.ppm`));
  const header = `P6\n${LONG_SIDE} ${LONG_SIDE}\n255\n`.length;
  const offset = header + ((LONG_SIDE - 5) * LONG_SIDE + 5) * 3;
  return [...ppm.subarray(offset, offset + 3)];
}

test('una bomba Flate en /Contents se recorre dentro del tiempo y la memoria fijados', () => {
  const bomb: PdfFixture = {
    dictionary: '/Filter /FlateDecode',
    data: deflateSync(withLastSquare(new Uint8Array(BOMB_BYTES))),
  };
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>'],
      [4, bomb],
    ]),
    '/Root 1 0 R',
  );

  const run = runFirstPage('bomba', bytes);

  expect(run.stderr).toBe('');
  expect(run.exitCode).toBe(0);
  expect(run.residentBytes).toBeLessThan(MAX_RESIDENT_BYTES);
  expect(lastSquarePixel('bomba')).toEqual([255, 0, 0]);
}, 30_000);

const HUGE_IMAGE =
  '/Type /XObject /Subtype /Image /Width 65535 /Height 32768 /ColorSpace /DeviceRGB /BitsPerComponent 8';

test('las imágenes de dimensiones desmesuradas agotan el presupuesto sin reservarlas', () => {
  const image = stream('x', `${HUGE_IMAGE} /Filter /ASCIIHexDecode`);
  const bytes = buildPages(
    [`${FIRST_SQUARE}${'/Im Do '.repeat(5)}`],
    '<< /XObject << /Im 4 0 R >> >>',
    [[4, image]],
  );

  const run = runFirstPage('imagen', bytes);

  expect(run.stderr).toContain('presupuesto agotado: work');
  expect(run.residentBytes).toBeLessThan(MAX_RESIDENT_BYTES);
}, 30_000);

test('una imagen desmesurada sin datos se lee por filas sin reservarla', () => {
  const bytes = buildPages(
    [`${FIRST_SQUARE}${'/Im Do '.repeat(5)}`],
    '<< /XObject << /Im 4 0 R >> >>',
    [[4, stream('x', HUGE_IMAGE)]],
  );

  const run = runFirstPage('imagen-por-filas', bytes);

  expect(run.exitCode).toBe(0);
  expect(run.stderr).toContain('truncado');
  expect(run.residentBytes).toBeLessThan(MAX_RESIDENT_BYTES);
}, 30_000);

test('un abanico de forms anidados agota el presupuesto y conserva lo dibujado', () => {
  const levels = 24;
  const forms = Array.from({ length: levels }, (_, level): [number, PdfFixture] => [
    4 + level,
    level === levels - 1
      ? form('')
      : form('/N Do /N Do', `<< /XObject << /N ${5 + level} 0 R >> >>`),
  ]);
  const bytes = buildPages([`${FIRST_SQUARE}/A Do`], '<< /XObject << /A 4 0 R >> >>', forms);

  const result = renderFirst(bytes, { maxWork: 5_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('agotar el trabajo de una página conserva lo dibujado y no afecta a la siguiente', () => {
  const heavy = `${FIRST_SQUARE}${'0 g 0 0 100 50 re f '.repeat(200)}`;
  const document = openDocument(buildPages([heavy, FIRST_SQUARE]), {
    page: { maxWork: 100_000 },
  });

  const first = document.renderPage(0, LONG_SIDE);
  const second = document.renderPage(1, LONG_SIDE);

  expect(first.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expect(first.problems.at(-1)).toContain('presupuesto');
  expectFirstSquare(first);
  expect(second.completion).toEqual({ kind: 'complete' });
  expectFirstSquare(second);
});

test('agotar el plazo conserva lo dibujado', () => {
  let time = 0;
  const content = `${FIRST_SQUARE}${'0 g 0 0 100 50 re f '.repeat(2000)}`;

  const result = renderFirst(buildPages([content]), {
    maxMilliseconds: 5,
    now: () => {
      time += 1;
      return time;
    },
  });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
  expectFirstSquare(result);
});

test('alternar re y cm sin pintar no cuesta un trabajo cuadrático sin límite', () => {
  const content = `${FIRST_SQUARE}${'0 0 1 1 re 1 0 0 1 0 0 cm '.repeat(5000)}`;

  const result = renderFirst(buildPages([content]), { maxWork: 5_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('un trazo con guiones más finos que un píxel carga su trabajo al presupuesto', () => {
  const content = `${FIRST_SQUARE}0 0 100 50 re W n 300 w 0 J [0.3 0.3] 0 d 0 20 m 100 20 l S`;

  const result = renderFirst(buildPages([content]), { maxWork: 200_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('los forms cargan sus bytes descomprimidos al presupuesto de la página', () => {
  const big = form(`0 0 1 rg 50 0 10 10 re f${' '.repeat(100_000)}`);
  const bytes = buildPages(
    [`${FIRST_SQUARE}/A Do /B Do`],
    '<< /XObject << /A 4 0 R /B 5 0 R >> >>',
    [
      [4, big],
      [5, big],
    ],
  );

  const result = renderFirst(bytes, { maxDecodedBytes: 150_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'decoded-bytes' });
  expectFirstSquare(result);
  expect(redAt(result, 55, 95)).toEqual([0, 0, 255]);
});

test('las imágenes repetidas cargan los píxeles que dibujan', () => {
  const image = stream(
    '\u0000',
    '/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
  );
  const content = `${FIRST_SQUARE}${'q 100 0 0 50 0 0 cm /Im Do Q '.repeat(100)}`;
  const bytes = buildPages([content], '<< /XObject << /Im 4 0 R >> >>', [[4, image]]);

  const result = renderFirst(bytes, { maxWork: 100_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('los grupos de transparencia y las máscaras suaves cargan sus píxeles', () => {
  const group = '/Group << /S /Transparency /CS /DeviceGray >>';
  const resources =
    '<< /XObject << /G 4 0 R >> /ExtGState << /M << /SMask << /S /Luminosity /G 4 0 R >> >> /N << /SMask /None >> >> >>';
  const extra: readonly (readonly [number, PdfFixture])[] = [[4, form('', '<< >>', group)]];

  for (const repeated of ['/G Do ', '/M gs /N gs ']) {
    const bytes = buildPages([`${FIRST_SQUARE}${repeated.repeat(100)}`], resources, extra);
    const result = renderFirst(bytes, { maxWork: 100_000 });

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
    expectFirstSquare(result);
  }
});

test('un patrón de mosaico y un sombreado repetidos cargan sus píxeles', () => {
  const pattern = stream(
    '0 g 0 0 5 5 re f',
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Resources << >>',
  );
  const shading =
    '<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 100 0] /Function << /FunctionType 2 /Domain [0 1] /N 1 >> >>';
  const resources = `<< /Pattern << /P 4 0 R >> /Shading << /S ${shading} >> >>`;

  for (const repeated of ['/Pattern cs /P scn 0 0 100 50 re f ', '/S sh ']) {
    const bytes = buildPages(
      [`${FIRST_SQUARE}0 0 100 50 re W n ${repeated.repeat(100)}`],
      resources,
      [[4, pattern]],
    );
    const result = renderFirst(bytes, { maxWork: 100_000 });

    expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
    expectFirstSquare(result);
  }
});

test('más de diez mil forms pequeños con su /BBox se dibujan todos', () => {
  const small = stream(
    '1 0 0 rg 0 0 100 100 re f',
    '/Type /XObject /Subtype /Form /BBox [0.5 0.5 9.5 9.5] /Resources << >>',
  );
  const content = `${'/A Do '.repeat(20_000)}q 1 0 0 1 90 0 cm /A Do Q`;
  const bytes = buildPages([content], '<< /XObject << /A 4 0 R >> >>', [[4, small]]);

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problemCount).toBe(0);
  expect(redAt(result, 95, 95)).toEqual([255, 0, 0]);
});

function tilingPattern(box: string, xStep: number, yStep: number, content: string): PdfFixture {
  return stream(
    content,
    `/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox ${box} /XStep ${xStep} /YStep ${yStep} /Resources << /Pattern << /Inner 5 0 R >> >>`,
  );
}

test('una celda de patrón mayor que el mosaico intermedio dibuja su parte visible', () => {
  const stripes = tilingPattern('[0 0 40 3000]', 40, 3000, '1 0 0 rg 0 0 20 3000 re f');
  const bytes = buildPages(
    ['/Pattern cs /P scn 0 0 100 100 re f'],
    '<< /Pattern << /P 4 0 R >> >>',
    [[4, stripes]],
  );

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(result.problemCount).toBe(0);
  for (const x of [10, 50, 90]) expect(redAt(result, x, 50)).toEqual([255, 0, 0]);
  for (const x of [30, 70]) expect(redAt(result, x, 50)).toEqual([255, 255, 255]);
});

test('un patrón anidado con celdas enormes se pinta', () => {
  const outer = tilingPattern(
    '[0 0 5000 5000]',
    5000,
    5000,
    '/Pattern cs /Inner scn 0 0 50 100 re f',
  );
  const inner = tilingPattern('[0 0 6000 6000]', 6000, 6000, '1 0 0 rg 0 0 6000 6000 re f');
  const bytes = buildPages(
    ['/Pattern cs /P scn 0 0 100 100 re f'],
    '<< /Pattern << /P 4 0 R >> >>',
    [
      [4, outer],
      [5, inner],
    ],
  );

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(result.problemCount).toBe(0);
  expect(redAt(result, 25, 50)).toEqual([255, 0, 0]);
  expect(redAt(result, 75, 50)).toEqual([255, 255, 255]);
});

test('las celdas visibles de un patrón enorme y muy estrecho se cargan al presupuesto', () => {
  const thin = tilingPattern('[0 0 0.001 3000]', 0.001, 3000, '0 g 0 0 1 1 re f');
  const bytes = buildPages(
    [`${FIRST_SQUARE}/Pattern cs /P scn 0 0 100 50 re f`],
    '<< /Pattern << /P 4 0 R >> >>',
    [[4, thin]],
  );

  const result = renderFirst(bytes, { maxWork: 5_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('una fuente cuya lectura se corta por el plazo se vuelve a leer en otra página', () => {
  let readings = 0;
  const content = 'BT /F1 50 Tf 10 10 Td (A) Tj ET';
  const pdf = buildTextPdf({ content, fonts: [TEXT_FONT] });
  const document = openDocument(pdf, {
    page: {
      maxMilliseconds: 10,
      now: () => {
        readings += 1;
        return readings === 9 ? 1000 : 0;
      },
    },
  });

  const first = document.renderPage(0, LONG_SIDE);
  const second = document.renderPage(0, LONG_SIDE);

  expect(first.completion).toEqual({ kind: 'partial', exhausted: 'time' });
  expect(first.problems.join(' ')).not.toContain('sustituta');
  expect(second.completion).toEqual({ kind: 'complete' });
  expect(second.problemCount).toBe(0);
  expect(second.surface.pixels).toEqual(openDocument(pdf).renderPage(0, LONG_SIDE).surface.pixels);
  expect(second.surface.pixels).not.toEqual(first.surface.pixels);
});

function grayImage(side: number): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
    data: deflateSync(new Uint8Array(side * side)),
  };
}

test('una imagen grande repetida miles de veces se descodifica como mucho dos veces', () => {
  const content = `${'q 10 0 0 10 500 500 cm /Im Do Q '.repeat(3000)}q 50 0 0 50 0 0 cm /Im Do Q`;
  const bytes = buildPages([content], '<< /XObject << /Im 4 0 R >> >>', [[4, grayImage(1100)]]);
  const read = spyOn(CosDocument.prototype, 'readImageStream');

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problemCount).toBe(0);
  expect(redAt(result, 25, 75)).toEqual([0, 0, 0]);
  expect(read.mock.calls.length).toBeLessThanOrEqual(2);
  read.mockRestore();
});

test('miles de usos visibles de una imagen se dibujan todos', () => {
  const content = `${'q 100 0 0 100 0 0 cm /Im Do Q '.repeat(10_000)}1 0 0 rg 0 0 100 100 re f`;
  const bytes = buildPages([content], '<< /XObject << /Im 4 0 R >> >>', [[4, grayImage(1)]]);

  const result = openDocument(bytes, { page: { now: () => 0 } }).renderPage(0, THUMBNAIL_SIDE);

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problemCount).toBe(0);
  expect(redAt(result, 5, 5)).toEqual([255, 0, 0]);
});

test('un form con miles de rectángulos usado más de mil veces no topa con un recuento', () => {
  const rects = `${'n '.repeat(8200)}${'0 200 1 1 re f '.repeat(100)}`;
  const content = `${'/A Do '.repeat(1001)}1 0 0 rg 0 90 10 10 re f`;
  const bytes = buildPages([content], '<< /XObject << /A 4 0 R >> >>', [[4, form(rects)]]);

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problemCount).toBe(0);
  expectFirstSquare(result);
}, 30_000);

test('miles de líneas más gruesas que la página con guiones ínfimos acaban en el plazo', () => {
  const content = `${FIRST_SQUARE}0 0 100 50 re W n 2000 w [0.02 0.02] 0 d ${'0 20 m 100 20 l S '.repeat(100_000)}`;

  const result = renderFirst(buildPages([content]), { maxMilliseconds: 200 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'time' });
  expectFirstSquare(result);
});

test('decenas de miles de trazos nulos con remate redondo se dibujan', () => {
  const content = `1 J ${'0 g 10 10 m 10 10 l S 1 0 0 RG 2 w 20 20 m 20 20 l S '.repeat(20_000)}`;

  const result = openDocument(buildPages([content])).renderPage(0, LONG_SIDE);

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(redAt(result, 20, 80)).toEqual([255, 0, 0]);
}, 30_000);

test('muchos content streams comprimidos que se inflan mucho no se acumulan en memoria', () => {
  const inflated: PdfFixture = {
    dictionary: '/Filter /FlateDecode',
    data: deflateSync(withLastSquare(new Uint8Array(30 * 1024 * 1024).fill(0x20))),
  };
  const references = '4 0 R '.repeat(40);
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents [${references}] >>`],
      [4, inflated],
    ]),
    '/Root 1 0 R',
  );

  const run = runFirstPage('acumulado', bytes);

  expect(run.stderr).toBe('');
  expect(run.exitCode).toBe(0);
  expect(run.residentBytes).toBeLessThan(MAX_ACCUMULATED_BYTES);
  expect(lastSquarePixel('acumulado')).toEqual([255, 0, 0]);
}, 30_000);

test('un fichero sin xref con cientos de miles de trailer sin cerrar falla pronto', () => {
  const bytes = encoder.encode(`%PDF-1.7\n${'trailer('.repeat(300_000)}`);

  const run = runFirstPage('trailers', bytes);

  expect(run.exitCode).toBe(1);
}, 30_000);

test('el plazo de apertura corta la reconstrucción y el árbol de páginas', () => {
  let time = 0;
  const bytes = encoder.encode(`%PDF-1.7\n${'1 0 obj << >> endobj '.repeat(100)}`);

  expect(() =>
    openDocument(bytes, {
      maxOpenMilliseconds: 5,
      now: () => {
        time += 1;
        return time;
      },
    }),
  ).toThrow(/plazo/);
});

const BLUE_SQUARE = '0 0 1 rg 50 0 10 10 re f';
const PADDED_SQUARE = encoder.encode(`${BLUE_SQUARE}${' '.repeat(100_000)}`);

function hexText(data: Uint8Array): Uint8Array {
  return encoder.encode(`${Buffer.from(data).toString('hex')}>`);
}

function runLength(data: Uint8Array): Uint8Array {
  const output: number[] = [];
  for (let start = 0; start < data.length; start += 128) {
    const chunk = data.subarray(start, start + 128);
    output.push(chunk.length - 1, ...chunk);
  }
  output.push(128);
  return Uint8Array.from(output);
}

test.each([
  ['/ASCIIHexDecode', hexText(PADDED_SQUARE)],
  ['/ASCII85Decode', encodeAscii85(PADDED_SQUARE)],
  ['/RunLengthDecode', runLength(PADDED_SQUARE)],
  ['/LZWDecode', encodeLzw(PADDED_SQUARE)],
  ['[/FlateDecode /ASCIIHexDecode]', deflateSync(hexText(PADDED_SQUARE))],
])('%s carga sus bytes descomprimidos al presupuesto', (filter, data) => {
  const filtered: PdfFixture = {
    dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter ${filter}`,
    data,
  };
  const bytes = buildPages([`${FIRST_SQUARE}/A Do`], '<< /XObject << /A 4 0 R >> >>', [
    [4, filtered],
  ]);

  const limited = renderFirst(bytes, { maxDecodedBytes: 50_000 });
  const free = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(limited.completion).toEqual({ kind: 'partial', exhausted: 'decoded-bytes' });
  expectFirstSquare(limited);
  expect(redAt(free, 55, 95)).toEqual([0, 0, 255]);
});

test('las etapas intermedias de una cadena de filtros se suman al presupuesto', () => {
  const chained: PdfFixture = {
    dictionary:
      '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter [/FlateDecode /ASCIIHexDecode]',
    data: deflateSync(
      encoder.encode(`${' '.repeat(40_000)}${Buffer.from(BLUE_SQUARE).toString('hex')}>`),
    ),
  };
  const bytes = buildPages(
    [`${FIRST_SQUARE}/A Do /B Do`],
    '<< /XObject << /A 4 0 R /B 5 0 R >> >>',
    [
      [4, chained],
      [5, chained],
    ],
  );

  const result = renderFirst(bytes, { maxDecodedBytes: 60_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'decoded-bytes' });
  expectFirstSquare(result);
});

test('una imagen en línea con filtros en cadena carga cada etapa', () => {
  const encoded = deflateSync(encoder.encode(`${' '.repeat(1_000_000)}00>`));
  const image = `BI /W 1 /H 1 /CS /G /BPC 8 /F [/Fl /AHx] ID ${Buffer.from(encoded).toString('latin1')} EI`;
  const content = Buffer.from(`${FIRST_SQUARE}${image}`, 'latin1');
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>'],
      [4, { dictionary: '', data: content }],
    ]),
    '/Root 1 0 R',
  );

  const result = renderFirst(bytes, { maxWork: 500_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('buscar el final de imágenes en línea rotas carga trabajo', () => {
  const broken = 'BI /W 1 /H 1 /CS /G /BPC 8 /F /Fl ID xxxx EI '.repeat(100);
  const bytes = buildPages([`${FIRST_SQUARE}${broken}`]);

  const result = renderFirst(bytes, { maxWork: 2_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('las funciones de tipo 4 interpretadas cargan los operadores que ejecutan', () => {
  const program = stream(
    `{ pop cvi copy 0 ${'1 add '.repeat(1000)}pop 0.5 }`,
    '/FunctionType 4 /Domain [0 1 0 1] /Range [0 1]',
  );
  const shading =
    '<< /ShadingType 1 /ColorSpace /DeviceGray /Matrix [100 0 0 100 0 0] /Function 4 0 R >>';
  const bytes = buildPages(
    [`${FIRST_SQUARE}0 0 100 50 re W n /S sh`],
    `<< /Shading << /S ${shading} >> >>`,
    [[4, program]],
  );

  const result = renderFirst(bytes, { maxWork: 5_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('agotar el presupuesto al leer una función muestreada no se queda en un aviso', () => {
  const samples = stream(
    '\u0000'.repeat(100_000),
    '/FunctionType 0 /Domain [0 1] /Range [0 1] /Size [100000] /BitsPerSample 8',
  );
  const shading =
    '<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [0 0 100 0] /Function 4 0 R >>';
  const bytes = buildPages([`${FIRST_SQUARE}/S sh`], `<< /Shading << /S ${shading} >> >>`, [
    [4, samples],
  ]);

  const result = renderFirst(bytes, { maxDecodedBytes: 50_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'decoded-bytes' });
  expectFirstSquare(result);
});

test('las imágenes más grandes que el tope descomprimido cuentan como trabajo', () => {
  const content = `q 50 0 0 50 0 0 cm /A Do Q q 50 0 0 50 50 0 cm /B Do Q ${FIRST_SQUARE}`;
  const bytes = buildPages([content], '<< /XObject << /A 4 0 R /B 5 0 R >> >>', [
    [4, grayImage(300)],
    [5, grayImage(300)],
  ]);

  const result = renderFirst(bytes, { maxDecodedBytes: 30_000 });
  const limited = renderFirst(bytes, { maxWork: 100_000 });

  expect(result.completion).toEqual({ kind: 'complete' });
  expect(result.problemCount).toBe(0);
  expect(redAt(result, 75, 75)).toEqual([0, 0, 0]);
  expect(limited.completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('miles de líneas con guiones ínfimos en un solo trazo no los materializan todos', () => {
  const content = `0 0 1 RG 1000 w [.016 .016] 0 d ${'0 250 m 500 250 l '.repeat(6600)}S`;
  const bytes = buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 500 500] /Contents 4 0 R >>'],
      [4, stream(content)],
    ]),
    '/Root 1 0 R',
  );

  const run = runFirstPage('guiones', bytes);

  expect(run.residentBytes).toBeLessThan(MAX_ACCUMULATED_BYTES);
  expect(run.exitCode).toBe(0);
  expect(run.stderr).not.toContain('presupuesto');
}, 30_000);

test('una fila muestreada carga cada línea de muestreo', () => {
  const content = `0 g ${'10 0 1 100 re '.repeat(3000)}f`;

  const result = renderFirst(buildPages([content]), { maxWork: 14_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('un patrón con un paso ínfimo y ninguna celda visible termina', () => {
  const pattern = stream(
    '0 g 0 0 1 1 re f',
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [200 0 210 1] /XStep 3000 /YStep 0.00000000000000001 /Resources << >>',
  );
  const bytes = buildPages(
    ['/Pattern cs /P scn 0 0 100 100 re f'],
    '<< /Pattern << /P 4 0 R >> >>',
    [[4, pattern]],
  );

  const run = runFirstPage('paso-infimo', bytes);

  expect(run.exitCode).toBe(0);
}, 30_000);

test('dibujar una imagen alta y estrecha carga las filas que recorre', () => {
  const image = stream(
    '\u0000'.repeat(10_000),
    '/Type /XObject /Subtype /Image /Width 1 /Height 10000 /ColorSpace /DeviceGray /BitsPerComponent 8',
  );
  const bytes = buildPages(['q 100 0 0 0.1 0 99.9 cm /Im Do Q'], '<< /XObject << /Im 4 0 R >> >>', [
    [4, image],
  ]);

  const result = openDocument(bytes, { page: { maxWork: 65_000 } }).renderPage(0, 1000);

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('releer un form con un comentario enorme carga los bytes recorridos', () => {
  const commented = form(`%${'x'.repeat(8_000_000)}`);
  const bytes = buildPages(
    [`${FIRST_SQUARE}${'/A Do '.repeat(6)}`],
    '<< /XObject << /A 4 0 R >> >>',
    [[4, commented]],
  );

  const result = renderFirst(bytes, { maxWork: 50_000_000 });

  expect(result.completion).toEqual({ kind: 'partial', exhausted: 'work' });
  expectFirstSquare(result);
});

test('un patrón de guiones largo cuenta los guiones que salen de verdad', () => {
  const dashes = '5 5 '.repeat(512);
  const content = `0 G 2 w [${dashes}] 0 d ${'0 50 m 10 50 l '.repeat(1025)}S`;

  const result = openDocument(buildPages([content])).renderPage(0, LONG_SIDE);

  expect(redAt(result, 2, 50)).toEqual([0, 0, 0]);
  expect(redAt(result, 7, 50)).toEqual([255, 255, 255]);
});

test('las celdas contiguas de un patrón grande no dejan costuras', () => {
  const pattern = stream(
    '0 g 0 0 3000 10 re f',
    '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 3000 10] /XStep 3000 /YStep 10 /Matrix [1 0 0 1 0 0.5] /Resources << >>',
  );
  const bytes = buildPages(
    ['/Pattern cs /P scn 0 0 100 100 re f'],
    '<< /Pattern << /P 4 0 R >> >>',
    [[4, pattern]],
  );

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  for (let row = 1; row < 99; row++) expect(redAt(result, 50, row)).toEqual([0, 0, 0]);
});

test('un patrón con pasos negativos usa su valor absoluto', () => {
  const pattern = tilingPattern('[0 0 10 10]', -10, -10, '1 0 0 rg 0 0 10 10 re f');
  const bytes = buildPages(
    ['/Pattern cs /P scn 0 0 100 100 re f'],
    '<< /Pattern << /P 4 0 R >> >>',
    [[4, pattern]],
  );

  const result = openDocument(bytes).renderPage(0, LONG_SIDE);

  expect(result.problemCount).toBe(0);
  expect(redAt(result, 55, 55)).toEqual([255, 0, 0]);
});

test('el texto de una página dice si está completo', () => {
  const pdf = buildTextPdf({ content: 'BT /F1 50 Tf 10 10 Td (A) Tj ET', fonts: [TEXT_FONT] });

  const complete = openDocument(pdf).pageText(0);
  const cut = openDocument(pdf, { page: { maxWork: 10 } }).pageText(0);

  expect(complete.completion).toEqual({ kind: 'complete' });
  expect(complete.glyphs.map((glyph) => glyph.text)).toEqual(['A']);
  expect(cut.completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test.each([
  ['/W [9007199254740992 9007199254740992 500]'],
  ['/W2 [9007199254740992 9007199254740992 -1000 500 880]'],
  ['/W [65535 9007199254740992 500 9007199254740990 [1 2 3 4]]'],
])(
  'las métricas CID fuera de rango no cuelgan el motor: %s',
  (metrics) => {
    const bytes = buildClassicPdf(
      new Map<number, PdfFixture>([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [
          3,
          '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
        ],
        [4, stream('BT /F1 10 Tf 10 10 Td <0041> Tj ET')],
        [
          5,
          '<< /Type /Font /Subtype /Type0 /BaseFont /Arial /Encoding /Identity-H /DescendantFonts [6 0 R] >>',
        ],
        [6, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Arial ${metrics} >>`],
      ]),
      '/Root 1 0 R',
    );

    const run = runFirstPage('metricas', bytes);

    expect(run.exitCode).toBe(0);
  },
  30_000,
);

function steppingClock(): () => number {
  let time = 0;
  return () => {
    time += 1;
    return time;
  };
}

const FREE_ENTRIES = 200_000;

test('el plazo de apertura corta una tabla xref enorme', () => {
  const header = '%PDF-1.7\n';
  const table = `xref\n0 ${FREE_ENTRIES}\n${'0000000000 65535 f \n'.repeat(FREE_ENTRIES)}`;
  const bytes = encoder.encode(
    `${header}${table}trailer\n<< /Size ${FREE_ENTRIES} >>\nstartxref\n${header.length}\n%%EOF`,
  );

  expect(() => CosDocument.open(bytes, { maxOpenMilliseconds: 1, now: steppingClock() })).toThrow(
    /plazo/,
  );
  expect(() => CosDocument.open(bytes)).not.toThrow();
});

test('el plazo de apertura corta un stream xref enorme', () => {
  const header = '%PDF-1.7\n';
  const rows = '\u0000\u0000'.repeat(FREE_ENTRIES);
  const object = `1 0 obj << /Type /XRef /Size ${FREE_ENTRIES} /W [1 1 0] /Length ${rows.length} >>\nstream\n${rows}\nendstream endobj\n`;
  const bytes = encoder.encode(`${header}${object}startxref\n${header.length}\n%%EOF`);

  expect(() => CosDocument.open(bytes, { maxOpenMilliseconds: 1, now: steppingClock() })).toThrow(
    /plazo/,
  );
  expect(() => CosDocument.open(bytes)).not.toThrow();
});

test('reconstruir la xref tras un árbol de páginas ilegible conserva el plazo de apertura', () => {
  const text = new TextDecoder('latin1').decode(buildPages([FIRST_SQUARE]));
  const offset = String(text.indexOf('1 0 obj')).padStart(10, '0');
  const shifted = String(text.indexOf('1 0 obj') + 1).padStart(10, '0');
  const bytes = Uint8Array.from(
    Buffer.from(text.replace(`${offset} 00000 n`, `${shifted} 00000 n`), 'latin1'),
  );
  const overruns: number[] = [];
  let opened = 0;
  for (let limit = 1; limit <= 200; limit += 1) {
    const now = steppingClock();
    const start = now();
    try {
      openDocument(bytes, { maxOpenMilliseconds: limit, now });
    } catch {
      continue;
    }
    opened += 1;
    if (now() - start > limit + 2) overruns.push(limit);
  }

  expect(opened).toBeGreaterThan(0);
  expect(overruns).toEqual([]);
});
