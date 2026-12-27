import { expect, test } from 'bun:test';
import type { DrawTarget } from '../src/content/draw-target.ts';
import { interpretPage } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { MAX_TEXT_CLIP_SEGMENTS } from '../src/content/text-clip.ts';
import { buildContentPage, createRecordingTarget, interpretContent } from './content-fixtures.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  interpretTextPdf,
  SQUARE_GLYPH,
  TRIANGLE_GLYPH,
} from './text-fixtures.ts';
import type { TestCmap } from './truetype-builder.ts';

const BASE_CMAP: TestCmap = {
  platform: 3,
  encoding: 1,
  format: 4,
  mappings: [
    [0x41, 1],
    [0x42, 2],
    [0x43, 3],
  ],
};

const BASE_FONT: EmbeddedFontSpec = {
  name: 'ClipFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [BASE_CMAP],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 65: 500, 66: 300, 67: 200 },
};

function interpretText(content: string) {
  const recording = createRecordingTarget();
  const { report } = interpretTextPdf(
    buildTextPdf({ fonts: [BASE_FONT], content, mediaBox: '[0 0 200 200]' }),
    recording.target,
  );
  return { recording, report };
}

function recordingTargetWithEvents() {
  const events: string[] = [];
  const target: DrawTarget = {
    fillPath() {
      events.push('fill');
    },
    strokePath() {
      events.push('stroke');
    },
    showGlyphs() {
      events.push('glyphs');
    },
    drawImage() {
      events.push('image');
    },
    clipPath() {
      events.push('clip');
    },
    saveClip() {
      events.push('save');
    },
    restoreClip() {
      events.push('restore');
    },
  };
  return { events, target };
}

test('W y W* no recortan hasta el operador que pinta o termina el path', () => {
  const onlyPending = interpretContent({ contents: '0 0 10 10 re W' });
  expect(onlyPending.report.problemCount).toBe(0);
  expect(onlyPending.recording.clips).toEqual([]);

  const afterFill = interpretContent({ contents: '0 0 10 10 re W f 20 20 5 5 re f' });
  expect(afterFill.recording.fills).toHaveLength(2);
  expect(afterFill.recording.calls).toEqual(['fill', 'fill']);
  expect(afterFill.recording.clips).toHaveLength(1);
  expect(afterFill.recording.clips[0]?.rule).toBe('nonzero');

  const afterEndPath = interpretContent({ contents: '0 0 10 10 re W* n 20 20 5 5 re f' });
  expect(afterEndPath.recording.fills).toHaveLength(1);
  expect(afterEndPath.recording.clips).toHaveLength(1);
  expect(afterEndPath.recording.clips[0]?.rule).toBe('even-odd');
});

test('el recorte pendiente se aplica después de pintar tanto relleno como trazo', () => {
  for (const operator of ['S', 'f', 'f*', 'B', 'B*', 'b', 'b*']) {
    const { events, target } = recordingTargetWithEvents();
    const { document, page } = buildContentPage({
      contents: `0 0 20 20 re W ${operator}`,
    });
    interpretPage(document, page, IDENTITY, target);
    if (operator === 'S') expect(events).toEqual(['stroke', 'clip']);
    if (operator === 'f' || operator === 'f*') expect(events).toEqual(['fill', 'clip']);
    if (operator === 'B' || operator === 'B*' || operator === 'b' || operator === 'b*') {
      expect(events).toEqual(['fill', 'stroke', 'clip']);
    }
  }
});

test('q y Q guardan y restauran el recorte con un orden exacto', () => {
  const { events, target } = recordingTargetWithEvents();
  const { document, page } = buildContentPage({
    contents: 'q 0 0 10 10 re W n Q 0 0 20 20 re W n',
  });
  interpretPage(document, page, IDENTITY, target);
  expect(events).toEqual(['save', 'clip', 'restore', 'clip']);
});

test('los modos de texto 4 a 7 acumulan todos los glifos y solo recortan al ET', () => {
  for (let mode = 0; mode <= 7; mode++) {
    const { recording, report } = interpretText(`BT /F1 100 Tf ${mode} Tr 20 100 Td (AA) Tj ET`);
    expect(report.problemCount).toBe(0);
    expect(recording.runs).toHaveLength(1);
    if (mode >= 4) {
      expect(recording.clips).toHaveLength(1);
      expect(recording.clips[0]?.rule).toBe('nonzero');
      expect(recording.clips[0]?.path.verbs.length).toBe(10);
    } else {
      expect(recording.clips).toHaveLength(0);
    }
  }

  const beforeEnd = interpretText('BT /F1 100 Tf 7 Tr 20 100 Td (A) Tj (A) Tj');
  expect(beforeEnd.recording.clips).toHaveLength(0);

  const withEnd = interpretText('BT /F1 100 Tf 7 Tr 20 100 Td (A) Tj (A) Tj ET');
  expect(withEnd.recording.clips).toHaveLength(1);
  expect(withEnd.recording.clips[0]?.path.verbs.length).toBe(10);
});

test('solo los glifos mostrados en modos que recortan entran en el recorte de texto', () => {
  const { recording, report } = interpretText(
    'BT /F1 100 Tf 7 Tr 20 100 Td (A) Tj 0 Tr (B) Tj 7 Tr (A) Tj ET',
  );
  expect(report.problemCount).toBe(0);
  expect(recording.clips).toHaveLength(1);
  expect(recording.clips[0]?.path.verbs.length).toBe(10);
});

test('el recorte de texto corta por el tope de segmentos y anota un problema', () => {
  const glyphCount = Math.ceil(MAX_TEXT_CLIP_SEGMENTS / 5) + 5;
  const content = `BT /F1 100 Tf 7 Tr 20 100 Td (${'A'.repeat(glyphCount)}) Tj ET`;
  const { recording, report } = interpretText(content);
  expect(report.problemCount).toBe(1);
  expect(report.problems[0]).toContain('recorte de texto');
  expect(recording.clips).toHaveLength(1);
  expect(recording.clips[0]?.path.verbs.length).toBeLessThanOrEqual(MAX_TEXT_CLIP_SEGMENTS);
});

test('guardar estado con recortes anidados no desborda los recortes', () => {
  const { recording, report } = interpretContent({
    contents: `${'q '.repeat(260)}0 0 10 10 re W n ${'Q '.repeat(260)}0 0 20 20 re f`,
  });
  expect(report.problemCount).toBe(0);
  expect(recording.clips).toHaveLength(1);
  expect(recording.fills).toHaveLength(1);
});
