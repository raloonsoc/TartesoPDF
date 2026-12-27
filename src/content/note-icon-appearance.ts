import { writePolyline } from './appearance-paths.ts';
import { annotationColor, type Markup, writeOpacity } from './markup-values.ts';

export const ICON_SIDE = 20;

const DEFAULT_PAPER = '1 0.85 0.3 rg';
const PAGE_OUTLINE = [
  { x: 2, y: 1 },
  { x: 18, y: 1 },
  { x: 18, y: 14 },
  { x: 13, y: 19 },
  { x: 2, y: 19 },
];
const FOLD = [
  { x: 13, y: 19 },
  { x: 13, y: 14 },
  { x: 18, y: 14 },
];
const TEXT_ROWS = [11, 8, 5];

export function writeNoteIcon(markup: Markup): void {
  const { builder } = markup;
  writeOpacity(markup);
  builder.write(annotationColor(markup, 'C', 'fill', DEFAULT_PAPER) ?? DEFAULT_PAPER);
  builder.write('0 G');
  builder.operator('w', 1);
  writePolyline(builder, PAGE_OUTLINE);
  builder.write('b');
  writePolyline(builder, FOLD);
  builder.write('S');
  for (const y of TEXT_ROWS) {
    writePolyline(builder, [
      { x: 5, y },
      { x: 15, y },
    ]);
    builder.write('S');
  }
}
