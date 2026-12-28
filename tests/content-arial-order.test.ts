import { describe, expect, test } from 'bun:test';
import { createRecordingTarget } from './content-fixtures.ts';
import { text } from './damaged-font-fixtures.ts';
import { interpretTextPdf } from './text-fixtures.ts';
import { buildType0Pdf } from './type0-fixtures.ts';

const ARIAL_WIDTHS =
  '3 [278 278 355 556] 36 [667 667 722 722 667 611] 589 [635] 602 [556 573 531 365 583 556 669 458]';
const CODES = '<024D025D00030024>';

function show(options: { name?: string; widths?: string; encoding?: string; map?: boolean }) {
  const recording = createRecordingTarget();
  const bytes = buildType0Pdf({
    fonts: [
      {
        name: options.name ?? 'Arial',
        encoding: options.encoding ?? 'Identity-H',
        descendant: {
          subtype: 'CIDFontType2',
          cidFontExtra: `/W [${options.widths ?? ARIAL_WIDTHS}]`,
          ...(options.map === true ? { cidToGidMap: Uint8Array.of(0, 0) } : {}),
        },
      },
    ],
    content: text(CODES),
  });
  const { report } = interpretTextPdf(bytes, recording.target);
  const run = recording.runs[0];
  const codes = [...(run?.codes ?? [])];
  return {
    drawn: codes.map((code) => (run?.font.outline(code, 2)?.verbs.length ?? 0) > 0),
    unicode: codes.map((code) => run?.font.unicode(code, 2) ?? '').join(''),
    problems: report.problems,
  };
}

describe('Arial compuesta sin programa ni /ToUnicode', () => {
  test('dibuja latín y cirílico cuando /W prueba el orden de glifos de Arial', () => {
    const shown = show({});
    expect(shown.drawn).toEqual([true, true, false, true]);
    expect(shown.unicode).toBe('Уг A');
    expect(shown.problems).toHaveLength(1);
  });

  test('no adivina nada cuando los anchos no casan o no bastan', () => {
    for (const widths of [
      ARIAL_WIDTHS.replace('635', '900'),
      '3 [278] 36 [667]',
      '3 [600 600 600 600 600 600 600 600 600 600]',
    ]) {
      expect(show({ widths }).drawn).toEqual([false, false, false, false]);
    }
  });

  test('solo vale para Arial con los CID tomados como glifos', () => {
    expect(show({ name: 'Verdana' }).drawn).toEqual([false, false, false, false]);
    expect(show({ map: true }).drawn).toEqual([false, false, false, false]);
  });
});

describe('prueba del orden de Arial en cada tramo', () => {
  const latin = '3 [278 278 355 556] 36 [667 667 722 722]';

  test('un ancho declarado igual a /DW también cuenta y desmiente', () => {
    const shown = show({ widths: `${latin} 589 [1000] 605 [1000]` });
    expect(shown.drawn).toEqual([false, false, false, false]);
  });

  test('un tramo sin prueba propia no se usa', () => {
    const shown = show({ widths: latin });
    expect(shown.drawn).toEqual([false, false, false, true]);
    expect(shown.unicode).toBe(' A');
  });
});
