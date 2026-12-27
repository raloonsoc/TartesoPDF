import { describe, expect, test } from 'bun:test';
import type { GlyphRun } from '../src/content/draw-target.ts';
import { createRecordingTarget } from './content-fixtures.ts';
import {
  BAR_GLYPH,
  EMPTY_GLYPH,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
  interpretTextPdf,
} from './text-fixtures.ts';
import { buildTrueTypeFont } from './truetype-builder.ts';
import { buildCidCff, cffOp, cffProgram } from './cff-builder.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';

const EMBEDDED_CMAP_MIXED = `
/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CMapName /Mixed def
2 begincodespacerange
  <41> <5A>
  <8140> <9FFC>
endcodespacerange
3 begincidchar
  <41> 1
  <8140> 2
  <42> 1
endcidchar
endcmap
end
end
`;

const MIXED_TO_UNICODE = `
/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
1 begincodespacerange
  <00> <FFFF>
endcodespacerange
4 beginbfchar
  <41> <0041>
  <8140> <4E2D>
  <42> <00660069>
  <43> <D83DDE00>
endbfchar
endcmap
end
end
`;

function trueTypeBytes(): Uint8Array {
  return buildTrueTypeFont({
    glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
    unitsPerEm: 1000,
    advances: [500, 600, 700, 800],
  });
}

function interpret(font: Type0FontSpec, content: string) {
  const recording = createRecordingTarget();
  const bytes = buildType0Pdf({ fonts: [font], content });
  const { document, page, report } = interpretTextPdf(bytes, recording.target);
  return { recording, report, document, page };
}

function onlyRun(recording: ReturnType<typeof createRecordingTarget>): GlyphRun {
  expect(recording.runs).toHaveLength(1);
  return firstRun(recording);
}

function firstRun(recording: ReturnType<typeof createRecordingTarget>): GlyphRun {
  const run = recording.runs[0];
  if (run === undefined) throw new Error('Falta la tirada');
  return run;
}

function mixedTrueTypeFont(overrides: Partial<Type0FontSpec> = {}): Type0FontSpec {
  return {
    name: 'MixedFont',
    encoding: { data: EMBEDDED_CMAP_MIXED },
    toUnicode: MIXED_TO_UNICODE,
    descendant: {
      subtype: 'CIDFontType2',
      program: { entry: 'FontFile2', bytes: trueTypeBytes() },
      cidToGidMap: 'Identity',
      cidFontExtra: '/DW 1000 /W [1 [600] 2 [700]]',
    },
    ...overrides,
  };
}

const CFF_EMPTY = cffProgram([cffOp(14)]);
const CFF_CALL_SUBR = cffProgram([0, 0, cffOp(21), -107, cffOp(10), cffOp(14)]);
const CFF_SQUARE_SUBR = cffProgram([
  500,
  0,
  cffOp(5),
  0,
  500,
  cffOp(5),
  -500,
  0,
  cffOp(5),
  cffOp(11),
]);
const CFF_TRIANGLE_SUBR = cffProgram([500, 0, cffOp(5), -250, 500, cffOp(5), cffOp(11)]);

function cidCffBytes(): Uint8Array {
  return buildCidCff({
    glyphs: [CFF_EMPTY, CFF_CALL_SUBR, CFF_CALL_SUBR],
    cids: [0, 5, 9],
    fdSelect: [0, 0, 1],
    fontDicts: [
      { localSubrs: [CFF_SQUARE_SUBR], defaultWidthX: 400 },
      { localSubrs: [CFF_TRIANGLE_SUBR], defaultWidthX: 600 },
    ],
    fdSelectFormat: 3,
    charsetFormat: 1,
  });
}

describe('Fuentes Type0 en contenido: CMaps y TrueType', () => {
  test('no parte los códigos multibyte y aplica /W y /DW', () => {
    const { recording, report } = interpret(
      mixedTrueTypeFont(),
      'BT /F1 10 Tf 20 30 Td <41814042> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([0x41, 0x8140, 0x42]);
    expect([...run.codeLengths]).toEqual([1, 2, 1]);
    expect([...run.offsets]).toEqual([0, 6, 13]);
    expect([...run.yOffsets]).toEqual([0, 0, 0]);
    expect(run.vertical).toBe(false);
    expect(run.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 20, f: 30 });
    expect(run.font.unicode(0x41, 1)).toBe('A');
    expect(run.font.unicode(0x8140, 2)).toBe('中');
    expect(run.font.unicode(0x42, 1)).toBe('fi');
    expect(run.font.unicode(0x43, 1)).toBe('😀');
    expect(run.font.unicode(0x8140, 1)).toBeUndefined();
  });

  test('respeta la longitud original en /ToUnicode aunque el valor numérico coincida', () => {
    const cmap = `
      2 begincodespacerange
        <41> <41>
        <0041> <0041>
      endcodespacerange
      2 begincidchar <41> 1 <0041> 2 endcidchar
    `;
    const toUnicode = `
      2 beginbfchar
        <41> <0041>
        <0041> <0058>
      endbfchar
    `;
    const { recording, report } = interpret(
      {
        name: 'LengthFont',
        encoding: { data: cmap },
        toUnicode,
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500] 2 [700]]',
        },
      },
      'BT /F1 10 Tf <410041> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([0x41, 0x41]);
    expect([...run.codeLengths]).toEqual([1, 2]);
    expect([...run.offsets]).toEqual([0, 5]);
    expect(run.font.unicode(0x41, 1)).toBe('A');
    expect(run.font.unicode(0x41, 2)).toBe('X');
  });

  test('TJ mezcla cadenas multibyte y números sin partir glifos', () => {
    const { recording, report } = interpret(
      mixedTrueTypeFont(),
      'BT /F1 10 Tf 100 200 Td [<418140> 200 <42>] TJ <41> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(2);
    const run = firstRun(recording);
    expect([...run.codes]).toEqual([0x41, 0x8140, 0x42]);
    expect([...run.codeLengths]).toEqual([1, 2, 1]);
    expect([...run.offsets]).toEqual([0, 6, 11]);
    expect(run.textMatrix.e).toBe(100);
    expect(recording.runs[1]?.textMatrix.e).toBe(117);
  });

  test('un código truncado al final se descarta sin romper los anteriores', () => {
    const { recording, report } = interpret(mixedTrueTypeFont(), 'BT /F1 10 Tf <41814081> Tj ET');
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([0x41, 0x8140]);
    expect([...run.codeLengths]).toEqual([1, 2]);
  });

  test('CIDToGIDMap como stream traduce CID a glifo y tolera un stream truncado', () => {
    const cmap = `
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      2 begincidchar <0005> 5 <0006> 6 endcidchar
    `;
    const mapBytes = Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 1);
    const { recording, report } = interpret(
      {
        name: 'MapFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidToGidMap: mapBytes,
          cidFontExtra: '/W [5 [500] 6 [600]]',
        },
      },
      'BT /F1 10 Tf <00050006> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.offsets]).toEqual([0, 5]);
    expect([...(run.font.outline(5, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.25, 0.5]);
    expect([...(run.font.outline(6, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]);

    const truncated = interpret(
      {
        name: 'ShortMapFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidToGidMap: Uint8Array.of(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0),
          cidFontExtra: '/W [5 [500] 6 [600]]',
        },
      },
      'BT /F1 10 Tf <00050006> Tj ET',
    );
    const truncatedRun = onlyRun(truncated.recording);
    expect([...(truncatedRun.font.outline(5, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.25, 0.5]);
    expect(truncatedRun.font.outline(6, 2)).toBeUndefined();
    expect(truncated.report.problems.length).toBe(1);
  });

  test('sin /CIDToGIDMap usa Identity y pinta el glifo con el mismo índice que el CID', () => {
    const cmap = `
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      1 begincidchar <0001> 1 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'IdentityMapFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500]]',
        },
      },
      'BT /F1 10 Tf <0001> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...(run.font.outline(1, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]);
  });
});

describe('Fuentes Type0 en contenido: CFF CID-keyed y métricas verticales', () => {
  test('CIDFontType0 con CFF CID-keyed dibuja con FDArray, FDSelect y Subrs locales', () => {
    const { recording, report } = interpret(
      {
        name: 'CidCffFont',
        encoding: 'Identity-H',
        toUnicode: '2 beginbfchar <0005> <0058> <0009> <0059> endbfchar',
        descendant: {
          subtype: 'CIDFontType0',
          program: { entry: 'FontFile3', bytes: cidCffBytes(), subtype: 'CIDFontType0C' },
          cidFontExtra: '/W [5 [500] 9 [600]]',
        },
      },
      'BT /F1 10 Tf <00050009> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([5, 9]);
    expect([...run.codeLengths]).toEqual([2, 2]);
    expect([...run.offsets]).toEqual([0, 5]);
    expect([...(run.font.outline(5, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.5, 0.5, 0, 0.5]);
    expect([...(run.font.outline(9, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.25, 0.5]);
    expect(run.font.unicode(5, 2)).toBe('X');
    expect(run.font.unicode(9, 2)).toBe('Y');
  });

  test('métricas verticales /W2 y /DW2 colocan el glifo y avanzan en Y', () => {
    const cmap = `
      /CMapName /Vertical def
      /WMode 1 def
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      3 begincidchar <0001> 1 <0002> 2 <0003> 3 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'VerticalFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra:
            '/W [1 [500] 2 [600] 3 [400]] /DW2 [800 -900] /W2 [1 [-1200 100 900] 2 2 -1100 120 850]',
        },
      },
      'BT /F1 10 Tf 20 30 Td <000100020003> Tj <0001> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(2);
    const run = firstRun(recording);
    expect(run.vertical).toBe(true);
    expect([...run.codes]).toEqual([1, 2, 3]);
    expect([...run.codeLengths]).toEqual([2, 2, 2]);
    expect([...run.offsets]).toEqual([-1, -1.2, -2]);
    expect([...run.yOffsets]).toEqual([-9, -20.5, -31]);
    expect(run.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 20, f: 30 });
    expect(recording.runs[1]?.textMatrix).toEqual({ a: 1, b: 0, c: 0, d: 1, e: 20, f: -2 });
  });

  test('un CMap Identity-V predefinido activa el modo vertical y TJ ajusta en Y', () => {
    const { recording, report } = interpret(
      {
        name: 'VerticalIdentityFont',
        encoding: 'Identity-V',
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500] 2 [600]] /W2 [1 [-1200 100 900] 2 2 -1100 120 850]',
        },
      },
      'BT /F1 10 Tf [<0001> 500 <0002>] TJ <0001> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(2);
    const run = firstRun(recording);
    expect(run.vertical).toBe(true);
    expect([...run.offsets]).toEqual([-1, -1.2]);
    expect([...run.yOffsets]).toEqual([-9, -25.5]);
    expect(run.textMatrix.f).toBe(0);
    expect(recording.runs[1]?.textMatrix.f).toBe(-28);
  });

  test('/W y /W2 admiten rangos enormes sin expandirlos', () => {
    const cmap = `
      /WMode 1 def
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      2 begincidchar <0001> 1 <FFFF> 65535 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'HugeMetricsFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/DW 900 /W [1 65535 400] /DW2 [880 -1000] /W2 [1 65535 -700 50 800]',
        },
      },
      'BT /F1 10 Tf <0001FFFF> Tj <0001> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(2);
    const run = firstRun(recording);
    expect(run.vertical).toBe(true);
    expect([...run.offsets]).toEqual([-0.5, -0.5]);
    expect([...run.yOffsets]).toEqual([-8, -15]);
    expect(recording.runs[1]?.textMatrix.f).toBe(-14);
  });
});

describe('Fuentes Type0 en contenido: robustez y carga perezosa', () => {
  test('un CMap incrustado truncado anota un problema y conserva lo leído', () => {
    const truncated = `
      1 begincodespacerange <41> <41> endcodespacerange
      1 begincidchar <41> 1
    `;
    const { recording, report } = interpret(
      {
        name: 'TruncatedCmapFont',
        encoding: { data: truncated },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500]]',
        },
      },
      'BT /F1 10 Tf <41> Tj ET',
    );
    expect(report.problemCount).toBe(1);
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([0x41]);
    expect([...run.offsets]).toEqual([0]);
  });

  test('un usecmap circular se corta, anota un problema y usa los mapeos locales', () => {
    const cmap = `
      1 begincodespacerange <41> <41> endcodespacerange
      1 begincidchar <41> 1 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'LoopCmapFont',
        encoding: { dictionary: '/UseCMap 25 0 R', data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500]]',
        },
      },
      'BT /F1 10 Tf <41> Tj ET',
    );
    expect(report.problemCount).toBe(1);
    expect(report.problems[0]).toContain('Ciclo');
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([0x41]);
    expect([...run.offsets]).toEqual([0]);
  });

  test('un usecmap por nombre igual al CMapName se detecta como ciclo', () => {
    const cmap = `
      /CMapName /Self def
      /Self usecmap
      1 begincodespacerange <41> <41> endcodespacerange
      1 begincidchar <41> 1 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'NamedLoopFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500]]',
        },
      },
      'BT /F1 10 Tf <41> Tj ET',
    );
    expect(report.problemCount).toBe(1);
    expect(report.problems[0]).toContain('Ciclo');
    expect([...onlyRun(recording).codes]).toEqual([0x41]);
  });

  test('un /CIDToGIDMap inválido informa, usa glifo 0 y lo mantiene con caché', () => {
    for (const extra of ['/CIDToGIDMap /Bogus', '/CIDToGIDMap 42']) {
      const { recording, report } = interpret(
        {
          name: 'InvalidMapFont',
          encoding: { data: EMBEDDED_CMAP_MIXED },
          descendant: {
            subtype: 'CIDFontType2',
            program: { entry: 'FontFile2', bytes: trueTypeBytes() },
            cidFontExtra: `${extra} /W [1 [600] 2 [700]]`,
          },
        },
        'BT /F1 10 Tf <418140> Tj ET',
      );
      const run = onlyRun(recording);
      expect(run.font.outline(0x41, 1)).toBeUndefined();
      expect(run.font.outline(0x41, 1)).toBeUndefined();
      expect(run.font.outline(0x8140, 2)).toBeUndefined();
      expect(report.problems).toHaveLength(1);
    }
  });

  test('las métricas /W y /W2 solapadas respetan la prioridad última', () => {
    const entries = `
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      5 begincidchar
        <0001> 1
        <0004> 4
        <0005> 5
        <0006> 6
        <000A> 10
      endcidchar
    `;
    const horizontal = interpret(
      {
        name: 'OverlapHorizontalFont',
        encoding: { data: entries },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 10 100 4 [200] 5 6 300]',
        },
      },
      'BT /F1 10 Tf <0001000400050006000A> Tj <0001> Tj ET',
    );
    expect(horizontal.report.problemCount).toBe(0);
    expect(horizontal.recording.runs).toHaveLength(2);
    const horizontalRun = firstRun(horizontal.recording);
    expect([...horizontalRun.offsets]).toEqual([0, 1, 3, 6, 9]);
    expect(horizontal.recording.runs[1]?.textMatrix.e).toBe(10);

    const vertical = interpret(
      {
        name: 'OverlapVerticalFont',
        encoding: { data: `/WMode 1 def ${entries}` },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/DW2 [880 -1000] /W2 [1 10 -1000 0 0 5 6 -1200 100 800]',
        },
      },
      'BT /F1 10 Tf <0001000400050006000A> Tj ET',
    );
    expect(vertical.report.problemCount).toBe(0);
    const verticalRun = onlyRun(vertical.recording);
    expect([...verticalRun.offsets]).toEqual([0, 0, -1, -1, 0]);
    expect([...verticalRun.yOffsets]).toEqual([0, -10, -28, -40, -44]);
  });

  test('sin programa incrustado conserva avances y texto y dibuja con la sustituta', () => {
    const { recording, report } = interpret(
      mixedTrueTypeFont({
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'none' },
          cidFontExtra: '/W [1 [600] 2 [700]]',
        },
      }),
      'BT /F1 10 Tf <418140> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.offsets]).toEqual([0, 6]);
    expect(run.font.outline(0x41, 1)?.verbs.length).toBeGreaterThan(0);
    expect(run.font.unicode(0x41, 1)).toBe('A');
  });

  test('/ToUnicode se lee de forma perezosa y solo al pedir el texto', () => {
    const { recording, report } = interpret(
      mixedTrueTypeFont({
        toUnicode: { dictionary: '/Filter /FlateDecode', data: Uint8Array.of(0, 1, 2, 3) },
      }),
      'BT /F1 10 Tf <418140> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect(report.problems).toHaveLength(0);
    expect(run.font.unicode(0x41, 1)).toBeUndefined();
    expect(report.problems.length).toBeGreaterThan(0);
  });

  test('el diccionario del CMap incrustado puede declarar /WMode 1', () => {
    const cmap = `
      1 begincodespacerange <0000> <FFFF> endcodespacerange
      1 begincidchar <0001> 1 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'VerticalDictFont',
        encoding: { dictionary: '/WMode 1', data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidFontExtra: '/W [1 [500]]',
        },
      },
      'BT /F1 10 Tf <0001> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect(run.vertical).toBe(true);
    expect([...run.offsets]).toEqual([-2.5]);
    expect([...run.yOffsets]).toEqual([-8.8]);
  });

  test('un CMap incrustado usa usecmap predefinido y hereda su codespace', () => {
    const cmap = `
      /Identity-H usecmap
      1 begincidchar <0001> 2 endcidchar
    `;
    const { recording, report } = interpret(
      {
        name: 'UsePredefinedFont',
        encoding: { data: cmap },
        descendant: {
          subtype: 'CIDFontType2',
          program: { entry: 'FontFile2', bytes: trueTypeBytes() },
          cidToGidMap: 'Identity',
          cidFontExtra: '/W [1 [500] 2 [700]]',
        },
      },
      'BT /F1 10 Tf <0001> Tj ET',
    );
    expect(report.problemCount).toBe(0);
    const run = onlyRun(recording);
    expect([...run.codes]).toEqual([1]);
    expect([...run.codeLengths]).toEqual([2]);
    expect([...run.offsets]).toEqual([0]);
    expect([...(run.font.outline(1, 2)?.points ?? [])]).toEqual([0, 0, 0.5, 0, 0.25, 0.5]);
  });
});
