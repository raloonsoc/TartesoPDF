import { buildCff, cffOp, cffProgram } from './cff-builder.ts';
import { createRecordingTarget } from './content-fixtures.ts';
import { buildTextPdf, type EmbeddedFontSpec, interpretTextPdf } from './text-fixtures.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';
import type { GlyphRun } from '../src/content/draw-target.ts';

export const EMPTY = cffProgram([cffOp(14)]);
export const SQUARE = cffProgram([
  500,
  0,
  0,
  cffOp(21),
  500,
  0,
  cffOp(5),
  0,
  500,
  cffOp(5),
  -500,
  0,
  cffOp(5),
  cffOp(14),
]);
export const BROKEN = cffProgram([500, 0, 0, cffOp(21), 500, 0, cffOp(5)]);
export const UNREADABLE = cffProgram([cffOp(2)]);
export const TRIANGLE = cffProgram([
  500,
  0,
  0,
  cffOp(21),
  500,
  0,
  cffOp(5),
  0,
  500,
  cffOp(5),
  cffOp(14),
]);
export const TO_UNICODE = `
1 begincodespacerange <00> <FF> endcodespacerange
3 beginbfchar
<41> <0041>
<42> <0042>
<43> <0043>
endbfchar
`;
export const TYPE0_TO_UNICODE = `
1 begincodespacerange <0000> <FFFF> endcodespacerange
1 beginbfchar
<0001> <0041>
endbfchar
`;

export function cff(): Uint8Array {
  return buildCff({
    glyphs: [
      { name: '.notdef', charstring: EMPTY },
      { name: 'A', charstring: SQUARE },
      { name: 'B', charstring: BROKEN },
      { name: 'C', charstring: SQUARE },
    ],
  });
}

type Shown = {
  readonly drawn: readonly boolean[];
  readonly text: string;
  readonly offsets: readonly number[];
  readonly problems: readonly string[];
};

function describeRuns(runs: readonly GlyphRun[], problems: () => readonly string[]): Shown {
  const drawn: boolean[] = [];
  const offsets: number[] = [];
  let text = '';
  for (const run of runs) {
    for (let index = 0; index < run.codes.length; index++) {
      const code = run.codes[index] ?? 0;
      const length = run.codeLengths[index] ?? 1;
      drawn.push(run.font.outline(code, length) !== undefined);
      text += run.font.unicode(code, length) ?? '?';
      offsets.push(run.offsets[index] ?? 0);
    }
  }
  return { drawn, text, offsets, problems: problems() };
}

export function showSimple(font: EmbeddedFontSpec, content: string): Shown {
  const recording = createRecordingTarget();
  const bytes = buildTextPdf({ fonts: [font], content });
  const { report } = interpretTextPdf(bytes, recording.target);
  return describeRuns(recording.runs, () => report.problems);
}

export function showType0(font: Type0FontSpec, content: string): Shown {
  const recording = createRecordingTarget();
  const bytes = buildType0Pdf({ fonts: [font], content });
  const { report } = interpretTextPdf(bytes, recording.target);
  return describeRuns(recording.runs, () => report.problems);
}

export function text(codes: string): string {
  return `BT /F1 10 Tf ${codes} Tj ET`;
}

export function namedCff(middle: Uint8Array): Uint8Array {
  return buildCff({
    glyphs: [
      { name: '.notdef', charstring: EMPTY },
      { name: 'A', charstring: SQUARE },
      { name: 'B', charstring: middle },
      { name: 'C', charstring: SQUARE },
    ],
  });
}

export function withoutWidths(program: Uint8Array): EmbeddedFontSpec {
  return {
    subtype: 'Type1',
    programEntry: 'FontFile3',
    programBytes: program,
    encoding: '/WinAnsiEncoding',
    omitWidths: true,
    missingWidth: 650,
  };
}

export function breakCharsetOffset(cffBytes: Uint8Array): Uint8Array {
  const output = cffBytes.slice();
  const start = output.findIndex((byte, index) => byte === 29 && output[index + 5] === 15);
  output.set([29, 0, 1, 0, 0, 15], start);
  return output;
}
