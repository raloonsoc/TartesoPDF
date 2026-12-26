import { describe, expect, test } from 'bun:test';
import type { GlyphRun } from '../src/content/draw-target.ts';
import { multiply } from '../src/content/matrix.ts';
import { MAX_GLYPHS_PER_PAGE } from '../src/content/text-operators.ts';
import type { TestCmap } from './truetype-builder.ts';
import { createRecordingTarget } from './content-fixtures.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  fontObjectNumber,
  interpretTextPdf,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';

const BASE_CMAPS: readonly TestCmap[] = [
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
];

const BASE_FONT: EmbeddedFontSpec = {
  name: 'TestFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: BASE_CMAPS,
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 32: 250, 65: 500, 66: 300, 67: 200 },
};

const SECOND_FONT: EmbeddedFontSpec = {
  name: 'SecondFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 800, 700, 600],
  cmaps: BASE_CMAPS,
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 800,
  widths: { 65: 800, 66: 700 },
};

type ContentOptions = {
  readonly fonts?: readonly EmbeddedFontSpec[];
  readonly resourcesExtra?: string;
};

function interpret(content: string, options: ContentOptions = {}) {
  const spec: {
    fonts: readonly EmbeddedFontSpec[];
    content: string;
    resourcesExtra?: string;
  } = {
    fonts: options.fonts ?? [BASE_FONT],
    content,
  };
  if (options.resourcesExtra !== undefined) spec.resourcesExtra = options.resourcesExtra;
  const bytes = buildTextPdf(spec);
  const recording = createRecordingTarget();
  const { report } = interpretTextPdf(bytes, recording.target);
  return { recording, report };
}

function requireRun(run: GlyphRun | undefined): GlyphRun {
  if (run === undefined) throw new Error('Falta la tirada');
  return run;
}

describe('Operadores de texto: tiradas y matrices', () => {
  test('Tj usa los avances de /Widths con Tc, Tw, Tz y Ts', () => {
    const { recording, report } = interpret(
      'BT /F1 10 Tf 1 Tc 2 Tw 50 Tz 3 Ts 20 30 Td (AB C) Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(1);
    const run = requireRun(recording.runs[0]);
    expect([...run.codes]).toEqual([0x41, 0x42, 0x20, 0x43]);
    expect([...run.offsets]).toEqual([0, 3, 5, 7.75]);
    expect(run.fontSize).toBe(10);
    expect(run.horizontalScale).toBe(0.5);
    expect(run.rise).toBe(3);
    expect(run.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 20, f: 30 });
    expect(run.matrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(run.fill).toEqual({ red: 0, green: 0, blue: 0 });
    expect(run.stroke).toBeUndefined();
  });

  test('muestra con los avances de /Widths sin espaciados', () => {
    const { recording, report } = interpret('BT /F1 10 Tf 20 30 Td (AB C) Tj ET');
    expect(report.problemCount).toBe(0);
    const run = requireRun(recording.runs[0]);
    expect([...run.offsets]).toEqual([0, 5, 8, 10.5]);
    expect(run.horizontalScale).toBe(1);
    expect(run.rise).toBe(0);
  });

  test('Tj avanza Tm pero Td parte de Tlm', () => {
    const { recording, report } = interpret(
      'BT /F1 10 Tf 20 30 Td (A) Tj (B) Tj 10 0 Td (C) Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(3);
    expect(requireRun(recording.runs[0]).textMatrix.e).toBe(20);
    expect(requireRun(recording.runs[1]).textMatrix.e).toBe(25);
    expect(requireRun(recording.runs[2]).textMatrix.e).toBe(30);
    expect(requireRun(recording.runs[2]).textMatrix.f).toBe(30);
  });

  test('TL, T*, comilla simple y comilla doble mueven de línea y muestran', () => {
    const { recording, report } = interpret(
      'BT /F1 10 Tf 12 TL 10 100 Td (A) Tj T* (B) Tj (C) \' 3 4 (A B) " ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(4);
    expect(requireRun(recording.runs[0]).textMatrix).toEqual({
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      e: 10,
      f: 100,
    });
    expect(requireRun(recording.runs[1]).textMatrix.f).toBe(88);
    expect(requireRun(recording.runs[2]).textMatrix.f).toBe(76);
    const quoteRun = requireRun(recording.runs[3]);
    expect(quoteRun.textMatrix.f).toBe(64);
    expect([...quoteRun.codes]).toEqual([0x41, 0x20, 0x42]);
    expect([...quoteRun.offsets]).toEqual([0, 9, 18.5]);
  });

  test('TD fija TL al negativo de ty', () => {
    const { recording, report } = interpret(
      'BT /F1 10 Tf 1 0 0 1 10 100 Tm 5 -20 TD (A) Tj T* (B) Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(requireRun(recording.runs[0]).textMatrix).toEqual({
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      e: 15,
      f: 80,
    });
    expect(requireRun(recording.runs[1]).textMatrix).toEqual({
      a: 1,
      b: 0,
      c: 0,
      d: 1,
      e: 15,
      f: 60,
    });
  });

  test('TJ entero es una tirada con números positivos y negativos', () => {
    const { recording, report } = interpret('BT /F1 10 Tf 100 200 Td [(A) 200 (B) -100 (C)] TJ ET');
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(1);
    const run = requireRun(recording.runs[0]);
    expect([...run.codes]).toEqual([0x41, 0x42, 0x43]);
    expect([...run.offsets]).toEqual([0, 3, 7]);
    expect(run.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 100, f: 200 });
  });

  test('TJ aplica Tz a los números y admite un número antes del primer glifo', () => {
    const scaled = interpret('BT /F1 10 Tf 50 Tz [(A) 200 (B)] TJ ET');
    expect(scaled.report.problemCount).toBe(0);
    const scaledRun = requireRun(scaled.recording.runs[0]);
    expect([...scaledRun.offsets]).toEqual([0, 1.5]);
    expect(scaledRun.horizontalScale).toBe(0.5);
    const leading = interpret('BT /F1 10 Tf [100 (A)] TJ (B) Tj ET');
    expect(leading.report.problemCount).toBe(0);
    expect(leading.recording.runs).toHaveLength(2);
    const leadingRun = requireRun(leading.recording.runs[0]);
    expect([...leadingRun.offsets]).toEqual([-1]);
    expect(leadingRun.textMatrix.e).toBe(0);
    expect(requireRun(leading.recording.runs[1]).textMatrix.e).toBe(4);
  });

  test('Tm girada coloca los glifos con la matriz indicada', () => {
    const { recording, report } = interpret('BT /F1 10 Tf 0 1 -1 0 100 200 Tm 1 Tc (AB) Tj ET');
    expect(report.problemCount).toBe(0);
    const run = requireRun(recording.runs[0]);
    expect(run.textMatrix).toEqual({ a: 0, b: 1, c: -1, d: 0, e: 100, f: 200 });
    expect([...run.offsets]).toEqual([0, 6]);
    const second = multiply({ a: 10, b: 0, c: 0, d: 10, e: 6, f: 0 }, run.textMatrix);
    expect(second.e).toBe(100);
    expect(second.f).toBe(206);
  });

  test('BT reinicia Tm y Tlm a la identidad sin perder la fuente', () => {
    const { recording, report } = interpret('BT /F1 10 Tf 50 50 Td (A) Tj ET BT (B) Tj ET');
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(2);
    expect(requireRun(recording.runs[0]).textMatrix.e).toBe(50);
    const second = requireRun(recording.runs[1]);
    expect(second.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
    expect(second.fontSize).toBe(10);
    expect(second.font).toBe(requireRun(recording.runs[0]).font);
  });

  test('los parámetros de texto valen fuera de BT y ET', () => {
    const { recording, report } = interpret(
      '/F1 10 Tf 1 Tc 2 Tw 50 Tz 3 Ts 12 TL 20 30 Td (A B) Tj',
    );
    expect(report.problemCount).toBe(0);
    const run = requireRun(recording.runs[0]);
    expect([...run.offsets]).toEqual([0, 3, 5.75]);
    expect(run.horizontalScale).toBe(0.5);
    expect(run.rise).toBe(3);
    expect(run.textMatrix.e).toBe(20);
    expect(run.textMatrix.f).toBe(30);
  });
});

describe('Modos de render y colores de texto', () => {
  const expectedFillModes = [0, 2, 4, 6];
  const expectedStrokeModes = [1, 2, 5, 6];
  const STROKE_STYLE = {
    width: 2,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: { lengths: [], phase: 0 },
  } as const;

  for (let mode = 0; mode <= 7; mode++) {
    test(`Tr ${mode} emite la tirada con relleno y/o trazo correctos`, () => {
      const { recording, report } = interpret(
        `1 0 0 rg 0 1 0 RG 2 w BT /F1 10 Tf ${mode} Tr (A) Tj ET`,
      );
      expect(report.problemCount).toBe(0);
      expect(recording.runs).toHaveLength(1);
      const run = requireRun(recording.runs[0]);
      expect([...run.codes]).toEqual([0x41]);
      if (expectedFillModes.includes(mode)) {
        expect(run.fill).toEqual({ red: 255, green: 0, blue: 0 });
      } else {
        expect(run.fill).toBeUndefined();
      }
      if (expectedStrokeModes.includes(mode)) {
        expect(run.stroke).toEqual({
          color: { red: 0, green: 255, blue: 0 },
          style: STROKE_STYLE,
        });
      } else {
        expect(run.stroke).toBeUndefined();
      }
    });
  }

  test('un espacio de color no admitido deja el color en undefined pero emite la tirada', () => {
    const { recording, report } = interpret('BT /F1 10 Tf /NoExiste cs (A) Tj ET');
    expect(report.problemCount).toBe(1);
    expect(recording.runs).toHaveLength(1);
    const run = requireRun(recording.runs[0]);
    expect(run.fill).toBeUndefined();
    expect(run.stroke).toBeUndefined();
  });
});

describe('Estado gráfico y texto', () => {
  test('q y Q restauran fuente y parámetros de texto', () => {
    const { recording, report } = interpret(
      'BT /F1 10 Tf 1 Tc 2 Tw 50 Tz 3 Ts (A) Tj ' +
        'q /F2 20 Tf 5 Tc 4 Tw 200 Tz 7 Ts 1 Tr (B) Tj Q (A B) Tj ET',
      { fonts: [BASE_FONT, SECOND_FONT] },
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(3);
    const first = requireRun(recording.runs[0]);
    const second = requireRun(recording.runs[1]);
    const third = requireRun(recording.runs[2]);
    expect(first.font).not.toBe(second.font);
    expect(third.font).toBe(first.font);
    expect(first.fontSize).toBe(10);
    expect(first.horizontalScale).toBe(0.5);
    expect(first.rise).toBe(3);
    expect(second.fontSize).toBe(20);
    expect(second.horizontalScale).toBe(2);
    expect(second.rise).toBe(7);
    expect(second.fill).toBeUndefined();
    expect(second.stroke).toBeDefined();
    expect(third.fontSize).toBe(10);
    expect(third.horizontalScale).toBe(0.5);
    expect(third.rise).toBe(3);
    expect(third.stroke).toBeUndefined();
    expect([...third.offsets]).toEqual([0, 3, 5.75]);
  });

  test('gs aplica /Font [referencia tamaño] y q/Q lo restauran', () => {
    const resourcesExtra = `/ExtGState << /GS2 << /Font [${fontObjectNumber(1)} 0 R 20] >> >>`;
    const { recording, report } = interpret('BT /F1 10 Tf q /GS2 gs (A) Tj Q (B) Tj ET', {
      fonts: [BASE_FONT, SECOND_FONT],
      resourcesExtra,
    });
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(2);
    const first = requireRun(recording.runs[0]);
    const second = requireRun(recording.runs[1]);
    expect(first.fontSize).toBe(20);
    expect(second.fontSize).toBe(10);
    expect(first.font).not.toBe(second.font);
  });

  test('Tf con un nombre inexistente anota un problema y no cambia la fuente', () => {
    const onlyInvalid = interpret('BT /NoExiste 12 Tf (A) Tj ET');
    expect(onlyInvalid.report.problemCount).toBe(1);
    expect(onlyInvalid.recording.runs).toEqual([]);
    const keepsPrevious = interpret('BT /F1 10 Tf /NoExiste 12 Tf (A) Tj ET');
    expect(keepsPrevious.report.problemCount).toBe(1);
    expect(keepsPrevious.recording.runs).toHaveLength(1);
    expect(requireRun(keepsPrevious.recording.runs[0]).fontSize).toBe(10);
  });

  test('cadenas vacías y TJ sin glifos no emiten tiradas pero sí avanzan por números', () => {
    const { recording, report } = interpret(
      'BT /F1 10 Tf 0 0 Td () Tj [] TJ [() 100 ()] TJ (A) Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(1);
    const run = requireRun(recording.runs[0]);
    expect(run.textMatrix.e).toBe(-1);
    expect([...run.codes]).toEqual([0x41]);
  });

  test('un operador de texto con operandos malos cuesta ese operador', () => {
    const cases = [
      'BT /F1 10 Tf (A) (B) Td ET',
      'BT /F1 10 Tf 123 Tj ET',
      'BT /F1 10 Tf (A) TJ ET',
      'BT /F1 10 Tf [(A) /B] TJ ET',
      'BT /F1 10 Tf 1 2 3 4 5 Tm ET',
      "BT /F1 10 Tf 123 ' ET",
      'BT /F1 10 Tf (A) 1 2 " ET',
      'BT /F1 10 Tf 9 Tr ET',
      'BT /F1 10 Tf 1.5 Tr ET',
    ];
    for (const content of cases) {
      const { recording, report } = interpret(content);
      expect(report.problemCount).toBe(1);
      expect(recording.runs).toEqual([]);
    }
    const preserved = interpret('BT /F1 10 Tf 1 Tc 50 Tz 12 34 Td (x) Tc (A B) Tj ET');
    expect(preserved.report.problemCount).toBe(1);
    const run = requireRun(preserved.recording.runs[0]);
    expect(run.horizontalScale).toBe(0.5);
    expect(run.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 12, f: 34 });
    expect([...run.offsets]).toEqual([0, 3, 4.75]);
  });
});

describe('Tope de glifos', () => {
  test('corta los glifos mostrados por encima del tope y anota un problema', () => {
    const many = 'A'.repeat(MAX_GLYPHS_PER_PAGE + 1);
    const { recording, report } = interpret(`BT /F1 10 Tf (${many}) Tj ET`);
    expect(report.problemCount).toBe(1);
    expect(recording.runs).toHaveLength(1);
    const run = requireRun(recording.runs[0]);
    expect(run.codes.length).toBe(MAX_GLYPHS_PER_PAGE);
    expect(run.offsets.length).toBe(MAX_GLYPHS_PER_PAGE);
  });
});

describe('Fuentes Type0 en contenido', () => {
  test('una fuente Type0 no emite tiradas ni avanza el texto', () => {
    const typeZero: EmbeddedFontSpec = { name: 'Type0Font', subtype: 'Type0' };
    const { recording, report } = interpret(
      'BT /F1 12 Tf (AB) Tj [(A) 500 (B)] TJ /F2 12 Tf (C) Tj ET',
      { fonts: [typeZero, BASE_FONT] },
    );
    expect(report.problemCount).toBe(1);
    expect(recording.runs).toHaveLength(1);
    const run = requireRun(recording.runs[0]);
    expect([...run.codes]).toEqual([0x43]);
    expect(run.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
  });
});
