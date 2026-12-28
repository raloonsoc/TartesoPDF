import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import {
  createOperatorBudget,
  readChunkedOperators,
  readContentOperators,
} from '../src/content/operator-reader.ts';
import type { Operand } from '../src/content/operand-parser.ts';
import { interpretPage } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { PathVerb } from '../src/content/path.ts';
import { createPathState } from '../src/content/path-builder.ts';
import { createProblemRecorder } from '../src/content/problem-report.ts';
import { bytesSource } from '../src/cos/content-source.ts';
import { createSurface } from '../src/raster/surface.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';
import { buildContentPage, interpretContent } from './content-fixtures.ts';
import { runEngine } from './engine-run.ts';
import { encodeAscii85 } from './filter-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const MAX_WHOLE_FILTER_BYTES = 256 * 1024 * 1024;
const WHOLE_CONTENT_BYTES = 64 * 1024 * 1024;
const OVER_THE_WHOLE = WHOLE_CONTENT_BYTES + 1024 * 1024;
const encoder = new TextEncoder();

const TRICKY = [
  '% comentario inicial\n',
  'q 1 0 0 1 -2.5 +3. cm /Nombre#20largo gs\n',
  '10 10 m 20.125 10 l 1 2 3 4 5 6 c h f*\n',
  '0 0 5 5 re f 1 J S\n',
  '[(a\\)b(c)d) -120 <414243>] TJ (x) Tj\n',
  '/P << /MCID 3 /V [true false null] >> BDC EMC\n',
  'BI /W 4 /H 1 /CS /G /BPC 8 ID EI Q\nEI Q\n',
  ') { zz 1 2 ] >> n\n',
  '12 34 l 1 1 m m l 1 2 3 m\n',
  '99 99 m',
].join('');

type Consumed = readonly [string, readonly Operand[]];

function wholeReading(content: string) {
  const recorder = createProblemRecorder();
  const consumed: Consumed[] = [];
  readContentOperators(encoder.encode(content), recorder, (operator, operands) => {
    consumed.push([operator, structuredClone(operands)]);
  });
  return { consumed, problems: recorder.problems };
}

function chunkedReading(content: string, windowBytes: number, withSink: boolean) {
  const recorder = createProblemRecorder();
  const consumed: Consumed[] = [];
  const consume = (operator: string, operands: readonly Operand[]) => {
    consumed.push([operator, structuredClone(operands)]);
  };
  const path = createPathState(recorder);
  readChunkedOperators({
    source: bytesSource(encoder.encode(content), () => {}),
    recorder,
    consume,
    budget: createOperatorBudget(),
    windowBytes,
    ...(withSink ? { sink: { path, paint: (operator) => consume(operator, []) } } : {}),
  });
  return { consumed, problems: recorder.problems, path };
}

describe('Lectura por partes', () => {
  test('un operador partido entre dos trozos no cambia el resultado', () => {
    const expected = wholeReading(TRICKY);

    for (let windowBytes = 1; windowBytes <= 96; windowBytes++) {
      const actual = chunkedReading(TRICKY, windowBytes, false);
      expect(actual.consumed).toEqual(expected.consumed);
      expect(actual.problems).toEqual(expected.problems);
    }
  });

  test('un comentario más largo que la ventana no la agota ni se interpreta', () => {
    const content = `1 0 m\n% ${'0 0 m '.repeat(100)}\n  % otro\r2 0 l S`;
    const expected = wholeReading(content);

    for (const windowBytes of [1, 7, 32, 64]) {
      const actual = chunkedReading(content, windowBytes, false);
      expect(actual.consumed).toEqual(expected.consumed);
      expect(actual.problems).toEqual(expected.problems);
    }
  });

  test('el carril de los trazados construye lo mismo que los operadores, partido por donde sea', () => {
    const content = '1 2 m 3.5 4 l 5 6 7 8 9 10 c h 1 1 2 2 re S 4 4 m 5 5 l f ';
    const painted = ['S', 'f'];
    const { move, line, cubic, close } = PathVerb;
    const verbs = [move, line, cubic, close, move, line, line, line, close, move, line];
    const coordinates = [
      [1, 2, 3.5, 4, 5, 6, 7, 8, 9, 10],
      [1, 1, 3, 1, 3, 3, 1, 3],
      [4, 4, 5, 5],
    ].flat();

    for (let windowBytes = 1; windowBytes <= 64; windowBytes++) {
      const actual = chunkedReading(content, windowBytes, true);
      const { builder } = actual.path;
      expect(actual.consumed.map(([operator]) => operator)).toEqual(painted);
      expect(actual.problems).toEqual([]);
      expect(Array.from(builder.verbs.subarray(0, builder.verbCount))).toEqual(verbs);
      expect(Array.from(builder.points.subarray(0, builder.pointCount))).toEqual(coordinates);
    }
  });
});

describe('Imágenes en línea partidas por la ventana', () => {
  test('no acepta un EI interior mientras la imagen no cabe en lo leído', () => {
    const size = 1024 * 1024;
    const data = ' EI Q %'.padEnd(size, 'x');
    const content = `BI /W 8192 /H 1024 /IM true ID ${data} EI\n0 0 1 1 re f`;
    const expected = wholeReading(content);

    const actual = chunkedReading(content, size, false);

    expect(actual.consumed.map(([operator]) => operator)).toEqual(['BI', 're', 'f']);
    expect(actual.consumed).toEqual(expected.consumed);
    expect(actual.problems).toEqual(expected.problems);
  });
});

describe('Contenido mayor que lo que se lee entero', () => {
  const padding = `${' '.repeat(1022)}n\n`.repeat(OVER_THE_WHOLE / 1024);
  const content = `0 0 1 1 re f\n${padding}5 5 10 10 re f`;

  test('decenas de miles de streams vacíos no agotan el presupuesto', () => {
    const { recording, report } = interpretContent({
      contents: [padding, ...new Array<string>(40_000).fill(''), '5 5 10 10 re f'],
    });

    expect(report.completion).toEqual({ kind: 'complete' });
    expect(recording.fills).toHaveLength(1);
  }, 30_000);

  test('lee por partes un Flate cuyos parámetros no piden predictor', () => {
    const huge = new Uint8Array(MAX_WHOLE_FILTER_BYTES + 1).fill(0x20);
    huge.set(encoder.encode('5 5 10 10 re f'), huge.length - 14);
    const data = deflateSync(huge, { level: 1 });

    for (const parameters of ['<< >>', '<< /Predictor 1 /Columns 7 >>', '[ null ]']) {
      const { recording, report } = interpretContent({
        contents: { dictionary: `/Filter [ /FlateDecode ] /DecodeParms ${parameters}`, data },
      });

      expect(report.problems).toEqual([]);
      expect(recording.fills).toHaveLength(1);
    }
  }, 60_000);

  test('el tope de lo leído por partes vale también para los Form XObject', () => {
    const form = {
      dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode',
      data: deflateSync(content, { level: 1 }),
    };
    for (const options of [
      { contents: content },
      {
        contents: '/Fm Do',
        resources: '<< /XObject << /Fm 4 0 R >> >>',
        extraObjects: [[4, form]] as const,
      },
    ]) {
      const { recording, report } = interpretContent(options, undefined, {
        maxStreamedBytes: 1024 * 1024,
      });

      expect(recording.fills).toHaveLength(1);
      expect(report.problems).toEqual([
        'El contenido leído por partes supera el tope de 1048576 bytes',
      ]);
    }
  }, 30_000);

  test('el tope de lo leído por partes vale también dentro de un patrón', () => {
    const { document, page } = buildContentPage({
      contents: '/Pattern cs /P scn 0 0 100 100 re f',
      resources: '<< /Pattern << /P 4 0 R >> >>',
      extraObjects: [
        [
          4,
          {
            dictionary:
              '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 100 100] /XStep 100 /YStep 100 /Resources << /XObject << /Fm 5 0 R >> >>',
            data: new TextEncoder().encode('/Fm Do'),
          },
        ],
        [
          5,
          {
            dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Filter /FlateDecode',
            data: deflateSync(content, { level: 1 }),
          },
        ],
      ],
    });
    const target = createRasterTarget(createSurface(100, 100, { red: 255, green: 255, blue: 255 }));

    const report = interpretPage(document, page, IDENTITY, target, undefined, {
      maxStreamedBytes: 1024 * 1024,
    });

    expect(report.problems).toEqual([
      'El contenido leído por partes supera el tope de 1048576 bytes',
    ]);
  }, 30_000);

  test('pasa por cientos de megabytes de comentarios sin ningún operador', () => {
    const comments = `%${'x'.repeat(1022)}\n`.repeat(OVER_THE_WHOLE / 1024);
    const { recording, report } = interpretContent({
      contents: `0 0 1 1 re f\n${comments}5 5 10 10 re f`,
    });

    expect(report.problemCount).toBe(0);
    expect(recording.fills).toHaveLength(2);
  }, 30_000);

  test('conserva su último dibujo, comprimido o sin comprimir', () => {
    for (const fixture of [
      content,
      { dictionary: '/Filter /FlateDecode', data: deflateSync(content, { level: 1 }) },
      { dictionary: '/Filter /FlateDecode', data: deflateSync(content, { level: 0 }) },
    ]) {
      const { recording, report } = interpretContent({ contents: fixture });

      expect(report.problemCount).toBe(0);
      expect(recording.fills).toHaveLength(2);
      expect([...(recording.fills[1]?.path.points ?? [])].slice(0, 2)).toEqual([5, 5]);
    }
  }, 30_000);

  test('admite filtros encadenados, en /Contents y en un Form XObject', () => {
    const data = encodeAscii85(deflateSync(content, { level: 1 }));
    const chain = '/Filter [ /ASCII85Decode /FlateDecode ]';
    const form = `/Type /XObject /Subtype /Form /BBox [0 0 100 100] ${chain}`;

    for (const options of [
      { contents: { dictionary: chain, data } },
      {
        contents: '/Fm Do /Fm Do',
        resources: '<< /XObject << /Fm 4 0 R >> >>',
        extraObjects: [[4, { dictionary: form, data }]] as const,
      },
    ]) {
      const { recording, report } = interpretContent(options);

      expect(report.problemCount).toBe(0);
      expect(recording.fills).toHaveLength('resources' in options ? 4 : 2);
    }
  }, 30_000);

  test('une los streams de /Contents aunque el operador quede partido entre dos', () => {
    const { recording, report } = interpretContent({
      contents: [`${padding}5 5 10`, '10 re', 'f'],
    });

    expect(report.problemCount).toBe(0);
    expect(recording.fills).toHaveLength(1);
  }, 30_000);

  test('anota un stream dañado y usa lo que se pudo leer', () => {
    const damaged = deflateSync(content, { level: 0 });
    damaged.fill(0xff, damaged.length - 70_000);
    const { recording, report } = interpretContent({
      contents: { dictionary: '/Filter /FlateDecode', data: damaged },
    });

    expect(recording.fills.length).toBeGreaterThan(0);
    expect(report.problemCount).toBeGreaterThan(0);
  }, 30_000);
});

describe('Memoria con contenidos enormes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-chunked-'));
  const SMALL_BYTES = 96 * 1024 * 1024;
  const LARGE_BYTES = 4 * SMALL_BYTES;
  const MARGIN_BYTES = 96 * 1024 * 1024;

  afterAll(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  function peakFor(name: string, length: number): number {
    const bytes = new Uint8Array(length).fill(0x20);
    for (let offset = 0; offset + 2 <= length; offset += 1024) bytes[offset] = 0x6e;
    const content: PdfFixture = {
      dictionary: '/Filter /FlateDecode',
      data: deflateSync(bytes, { level: 1 }),
    };
    const pdf = buildClassicPdf(
      new Map<number, PdfFixture>([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>'],
        [4, content],
      ]),
      '/Root 1 0 R',
    );
    const run = runEngine({
      directory,
      name,
      bytes: pdf,
      longSide: 100,
      page: 1,
      maxSeconds: 20,
    });
    expect(run.stderr).toBe('');
    expect(run.exitCode).toBe(0);
    return run.residentBytes;
  }

  test('no crece con el tamaño del contenido', () => {
    const small = peakFor('contenido-96', SMALL_BYTES);
    const large = peakFor('contenido-384', LARGE_BYTES);

    expect(large - small).toBeLessThan(MARGIN_BYTES);
  }, 60_000);
});

test('al completar el cupo de texto no interpreta trazados posteriores', () => {
  const recorder = createProblemRecorder();
  const path = createPathState(recorder);
  const seen: string[] = [];
  const consume = (operator: string) => {
    seen.push(operator);
  };
  readChunkedOperators({
    source: bytesSource(encoder.encode('q 0 0 m 20 20 l S Q '), () => {}),
    recorder,
    budget: createOperatorBudget(undefined, undefined, () => seen.length > 0),
    consume,
    sink: { path, paint: consume },
  });
  expect(seen).toEqual(['q']);
});
