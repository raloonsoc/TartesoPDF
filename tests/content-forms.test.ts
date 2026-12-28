import { expect, spyOn, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { interpretPage } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { MAX_FORM_BYTES, MAX_FORM_DEPTH } from '../src/content/form-xobject.ts';
import { createOperatorBudget, readContentOperators } from '../src/content/operator-reader.ts';
import { createProblemRecorder } from '../src/content/problem-report.ts';
import type { PdfFixture } from './pdf-builder.ts';
import {
  buildContentPage,
  createRecordingTarget,
  describePath,
  interpretContent,
} from './content-fixtures.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  fontObjectNumber,
  openTextPage,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';
import { openDocument } from '../src/render/open-document.ts';

const encoder = new TextEncoder();
const MAX_CONTENT_BYTES = 64 * 1024 * 1024;

const TEXT_FONT: EmbeddedFontSpec = {
  name: 'FormTextFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [
    {
      platform: 3,
      encoding: 1,
      format: 4,
      mappings: [
        [0x41, 1],
        [0x42, 2],
        [0x43, 3],
      ],
    },
  ],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 65: 500, 66: 300, 67: 200 },
};

function formFixture(content: string | Uint8Array, extra = ''): PdfFixture {
  return {
    dictionary: `/Type /XObject /Subtype /Form /BBox [0 0 100 100]${extra}`,
    data: typeof content === 'string' ? encoder.encode(content) : content,
  };
}

test('Do dibuja un Form XObject, hereda el color y recorta por /BBox', () => {
  const { recording, report } = interpretContent({
    contents: '1 0 0 rg /Fm Do 0 0 1 rg 30 0 10 10 re f',
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [[4, formFixture('0 0 10 10 re f')]],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(2);
  expect(recording.fills[0]?.color).toEqual({ red: 255, green: 0, blue: 0 });
  expect(recording.fills[0]?.matrix).toEqual(IDENTITY);
  expect(recording.fills[1]?.color).toEqual({ red: 0, green: 0, blue: 255 });
  expect(recording.clips).toHaveLength(1);
  const clip = recording.clips[0];
  expect(clip?.matrix).toEqual(IDENTITY);
  expect(clip?.rule).toBe('nonzero');
  if (clip === undefined) throw new Error('Falta el recorte del BBox');
  expect(describePath(clip.path)).toEqual([
    ['move', 0, 0],
    ['line', 100, 0],
    ['line', 100, 100],
    ['line', 0, 100],
    ['close'],
  ]);
});

test('un form anidado usado tres veces se dibuja en sus tres sitios y hereda recursos del form', () => {
  const { recording, report } = interpretContent({
    contents:
      'q 1 0 0 1 0 0 cm /Outer Do Q ' +
      'q 1 0 0 1 30 0 cm /Outer Do Q ' +
      'q 1 0 0 1 60 0 cm /Outer Do Q',
    resources: '<< /XObject << /Outer 4 0 R >> >>',
    extraObjects: [
      [4, formFixture('/Inner Do', ' /Resources << /XObject << /Inner 5 0 R /Deep 6 0 R >> >>')],
      [5, formFixture('/Deep Do')],
      [6, formFixture('0 0 5 5 re f')],
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(3);
  expect(recording.fills.map((fill) => fill.matrix.e)).toEqual([0, 30, 60]);
  expect(recording.fills.map((fill) => fill.matrix.f)).toEqual([0, 0, 0]);
});

test('aplica /Matrix del form compuesto con la CTM y transforma su /BBox', () => {
  const { recording, report } = interpretContent({
    contents: '1 0 0 1 100 200 cm /Fm Do',
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: '/Type /XObject /Subtype /Form /BBox [1 2 11 12] /Matrix [2 0 0 2 5 7]',
          data: encoder.encode('0 0 10 10 re f'),
        },
      ],
    ],
  });

  expect(report.problemCount).toBe(0);
  const expected = { a: 2, b: 0, c: 0, d: 2, e: 105, f: 207 };
  expect(recording.fills).toHaveLength(1);
  expect(recording.fills[0]?.matrix).toEqual(expected);
  expect(recording.clips[0]?.matrix).toEqual(expected);
  const clip = recording.clips[0];
  if (clip === undefined) throw new Error('Falta el recorte del BBox');
  expect(describePath(clip.path)).toEqual([
    ['move', 1, 2],
    ['line', 11, 2],
    ['line', 11, 12],
    ['line', 1, 12],
    ['close'],
  ]);
});

test('el estado gráfico que cambia un form no sobrevive a Do', () => {
  const { recording, report } = interpretContent({
    contents: '2 w 1 0 0 rg 1 0 0 RG 0.5 0 0 0.5 0 0 cm /Fm Do ' + '0 0 10 10 re f 0 0 m 10 0 l S',
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [[4, formFixture('5 w 0 1 0 rg 0 1 0 RG 1 0 0 1 20 30 cm 0 0 10 10 re f')]],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(2);
  expect(recording.fills[0]?.color).toEqual({ red: 0, green: 255, blue: 0 });
  expect(recording.fills[0]?.matrix).toEqual({ a: 0.5, b: 0, c: 0, d: 0.5, e: 10, f: 15 });
  expect(recording.fills[1]?.color).toEqual({ red: 255, green: 0, blue: 0 });
  expect(recording.fills[1]?.matrix).toEqual({ a: 0.5, b: 0, c: 0, d: 0.5, e: 0, f: 0 });
  expect(recording.strokes).toHaveLength(1);
  expect(recording.strokes[0]?.color).toEqual({ red: 255, green: 0, blue: 0 });
  expect(recording.strokes[0]?.style.width).toBe(2);
});

test('un form sin /Resources hereda los recursos de la página con sus fuentes', () => {
  const bytes = buildTextPdf({
    fonts: [TEXT_FONT],
    content: '/Inherited Do BT /F1 10 Tf 0 0 Td (B) Tj ET',
    resourcesExtra: '/XObject << /Inherited 20 0 R >>',
    extraObjects: [[20, formFixture('BT /F1 20 Tf 10 20 Td (A) Tj ET')]],
  });
  const document = openDocument(bytes);
  const items = document.pageText(0).glyphs;

  expect(items.map((item) => item.text)).toEqual(['A', 'B']);
  expect(items[0]).toMatchObject({ x: 10, y: 20, width: 10 });
  expect(items[1]).toMatchObject({ x: 0, y: 0, width: 3 });
});

test('un form con /Resources propios usa su fuente o su XObject y no los hereda de la página', () => {
  const inherited = buildTextPdf({
    fonts: [TEXT_FONT],
    content: '/Own Do',
    resourcesExtra: '/XObject << /Own 20 0 R >>',
    extraObjects: [
      [
        20,
        formFixture(
          'BT /F2 10 Tf 20 30 Td (C) Tj ET',
          ` /Resources << /Font << /F2 ${fontObjectNumber(0)} 0 R >> >>`,
        ),
      ],
    ],
  });
  const inheritedDocument = openDocument(inherited);
  expect(inheritedDocument.pageText(0).glyphs.map((item) => item.text)).toEqual(['C']);
  expect(inheritedDocument.renderPage(0, 100).problemCount).toBe(0);

  const isolated = buildTextPdf({
    fonts: [TEXT_FONT],
    content: '/Own Do 0 0 10 10 re f',
    resourcesExtra: '/XObject << /Own 20 0 R >>',
    extraObjects: [[20, formFixture('BT /F1 10 Tf (A) Tj ET 0 0 5 5 re f', ' /Resources << >>')]],
  });
  const recording = createRecordingTarget();
  const { document, page } = openTextPage(isolated);
  const report = interpretPage(document, page, IDENTITY, recording.target);
  expect(report.problemCount).toBe(1);
  expect(recording.runs).toHaveLength(0);
  expect(recording.fills).toHaveLength(2);
});

test('la extracción de texto interpreta forms, transforma posiciones y no decodifica imágenes', () => {
  const bytes = buildTextPdf({
    fonts: [TEXT_FONT],
    content: 'q 2 0 0 2 10 20 cm /Fm Do Q',
    resourcesExtra: '/XObject << /Fm 20 0 R /Im 21 0 R >>',
    extraObjects: [
      [20, formFixture('/Im Do BT /F1 10 Tf 20 30 Td (A) Tj ET', ' /Matrix [1 0 0 1 50 60]')],
      [
        21,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
          data: Uint8Array.of(0, 1, 2),
        },
      ],
    ],
  });
  const document = openDocument(bytes);
  const items = document.pageText(0).glyphs;

  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ text: 'A', x: 150, y: 200, width: 10 });
});

test('un form con imagen reutiliza la caché de imágenes de la página', () => {
  const imageData = Uint8Array.of(255, 0, 0, 0, 0, 255);
  const { recording, report } = interpretContent({
    contents: '/Fm Do /Fm Do',
    resources: '<< /XObject << /Fm 4 0 R /Im 5 0 R >> >>',
    extraObjects: [
      [4, formFixture('/Im Do')],
      [
        5,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
          data: imageData,
        },
      ],
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.images).toHaveLength(2);
  expect(recording.images[0]?.image).toBe(recording.images[1]?.image);
});

test('un form que se llama a sí mismo anota un problema y conserva el resto de la página', () => {
  const { recording, report } = interpretContent({
    contents: '/Self Do 0 0 10 10 re f',
    resources: '<< /XObject << /Self 4 0 R >> >>',
    extraObjects: [
      [4, formFixture('/Self Do 0 0 5 5 re f', ' /Resources << /XObject << /Self 4 0 R >> >>')],
    ],
  });

  expect(report.problemCount).toBe(1);
  expect(report.problems[0]).toContain('Ciclo');
  expect(recording.fills).toHaveLength(2);
});

test('un ciclo indirecto entre forms no impide terminar de dibujar', () => {
  const { recording, report } = interpretContent({
    contents: '/A Do 0 0 6 6 re f',
    resources: '<< /XObject << /A 4 0 R >> >>',
    extraObjects: [
      [4, formFixture('/B Do 0 0 5 5 re f', ' /Resources << /XObject << /B 5 0 R >> >>')],
      [5, formFixture('/A Do 0 0 4 4 re f', ' /Resources << /XObject << /A 4 0 R >> >>')],
    ],
  });

  expect(report.problemCount).toBe(1);
  expect(report.problems[0]).toContain('Ciclo');
  expect(recording.fills).toHaveLength(3);
});

test('un error al leer un form o al resolver sus recursos no pierde el resto del dibujo', () => {
  const brokenStream = interpretContent({
    contents: '/Fm Do 0 0 10 10 re f',
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Filter /Desconocido',
          data: encoder.encode('0 0 5 5 re f'),
        },
      ],
    ],
  });
  expect(brokenStream.report.problemCount).toBe(1);
  expect(brokenStream.recording.fills).toHaveLength(1);

  const brokenResources = interpretContent({
    contents: '/Outer Do 0 0 10 10 re f',
    resources: '<< /XObject << /Outer 4 0 R >> >>',
    extraObjects: [
      [4, formFixture('/Missing Do 0 0 5 5 re f', ' /Resources << /XObject << /Inner 5 0 R >> >>')],
    ],
  });
  expect(brokenResources.report.problemCount).toBe(1);
  expect(brokenResources.recording.fills).toHaveLength(2);

  const invalidBBox = interpretContent({
    contents: '/Fm Do 0 0 10 10 re f',
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 10]',
          data: encoder.encode('0 0 5 5 re f'),
        },
      ],
    ],
  });
  expect(invalidBBox.report.problemCount).toBe(1);
  expect(invalidBBox.recording.fills).toHaveLength(1);
});

test('limita la profundidad de anidamiento de forms sin ciclo', () => {
  const extraObjects: [number, PdfFixture][] = [];
  for (let index = 0; index <= MAX_FORM_DEPTH; index += 1) {
    const next = index < MAX_FORM_DEPTH ? `/Next ${11 + index} 0 R` : '';
    const resources = index < MAX_FORM_DEPTH ? ` /Resources << /XObject << ${next} >> >>` : '';
    const content = index < MAX_FORM_DEPTH ? '/Next Do' : '0 0 5 5 re f';
    extraObjects.push([10 + index, formFixture(content, resources)]);
  }
  const { recording, report } = interpretContent({
    contents: '/F0 Do 0 0 10 10 re f',
    resources: '<< /XObject << /F0 10 0 R >> >>',
    extraObjects,
  });

  expect(report.problemCount).toBe(1);
  expect(report.problems[0]).toContain('profundidad');
  expect(recording.fills).toHaveLength(1);
});

test('el texto anterior y posterior a un form comparte su presupuesto de glifos', () => {
  const maxGlyphs = 1000;
  const many = 'A'.repeat(maxGlyphs);
  const bytes = buildTextPdf({
    fonts: [TEXT_FONT],
    content: 'BT /F1 10 Tf (AB) Tj ET /Fm Do BT /F1 10 Tf (C) Tj ET',
    resourcesExtra: '/XObject << /Fm 20 0 R >>',
    extraObjects: [[20, formFixture(`BT /F1 10 Tf (${many}) Tj ET`)]],
  });
  const recording = createRecordingTarget();
  const { document, page } = openTextPage(bytes);
  const options = { maxGlyphs };
  const report = interpretPage(document, page, IDENTITY, recording.target, undefined, options);
  expect(recording.runs.map((run) => run.codes.length)).toEqual([2, maxGlyphs - 2]);
  expect(report.problemCount).toBe(1);
  expect(report.problems[0]).toContain('glifos');
});

test('dibuja decenas de miles de invocaciones de form y descomprime cada stream una vez', () => {
  const { document, page } = buildContentPage({
    contents: '/Fm Do '.repeat(20_000),
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [[4, formFixture('0 0 1 1 re f')]],
  });
  const read = spyOn(document, 'readStream');
  const recording = createRecordingTarget();

  const report = interpretPage(document, page, IDENTITY, recording.target);

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(20_000);
  expect(read).toHaveBeenCalledTimes(2);
});

test('la descompresión de cada form recibe solo los bytes restantes y no reintenta un stream roto', () => {
  const { document, page } = buildContentPage({
    contents: '/A Do /B Do /B Do 0 0 10 10 re f',
    resources: '<< /XObject << /A 4 0 R /B 5 0 R >> >>',
    extraObjects: [
      [4, formFixture('q Q')],
      [5, formFixture(Uint8Array.of(1, 2), ' /Filter /FlateDecode')],
    ],
  });
  const read = spyOn(document, 'readStream');
  const recording = createRecordingTarget();
  const report = interpretPage(document, page, IDENTITY, recording.target);
  expect(report.problemCount).toBe(2);
  expect(recording.fills).toHaveLength(1);
  expect(read.mock.calls.map((call) => call.slice(1))).toEqual([
    [MAX_CONTENT_BYTES, 'salvage'],
    [MAX_FORM_BYTES, 'salvage'],
    [MAX_FORM_BYTES - 3, 'salvage'],
  ]);
});

test('un form mayor que lo que se guarda en la página se recorre por partes', () => {
  const oversized = new Uint8Array(MAX_FORM_BYTES + 1);
  oversized.fill(0x20);
  oversized.set(new TextEncoder().encode('0 0 5 5 re f'), oversized.length - 12);
  const { recording, report } = interpretContent({
    contents: '/Fm Do 0 0 10 10 re f',
    resources: '<< /XObject << /Fm 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: '/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Filter /FlateDecode',
          data: deflateSync(oversized),
        },
      ],
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.fills).toHaveLength(2);
  const last = recording.fills[1];
  expect(last && describePath(last.path)[0]).toEqual(['move', 0, 0]);
  expect(last && describePath(last.path)[2]).toEqual(['line', 10, 10]);
});

test('el presupuesto de operadores se comparte y se anota una sola vez', () => {
  const recorder = createProblemRecorder();
  const budget = createOperatorBudget(2);
  const operators: string[] = [];
  readContentOperators(
    encoder.encode('n n n'),
    recorder,
    (operator) => {
      operators.push(operator);
    },
    budget,
  );
  expect(operators).toEqual(['n', 'n']);
  expect(recorder.problemCount).toBe(1);

  readContentOperators(
    encoder.encode('n'),
    recorder,
    (operator) => {
      operators.push(operator);
    },
    budget,
  );
  expect(operators).toEqual(['n', 'n']);
  expect(recorder.problemCount).toBe(1);
});
