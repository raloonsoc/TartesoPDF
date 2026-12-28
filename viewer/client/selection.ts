import { type DisplayRect, type PageGeometry, pageRectToDisplay } from './page-geometry.ts';
import type { LayoutGlyph, PageLayout, TextBox } from './text-layout.ts';

export type SelectionPoint = {
  readonly pageIndex: number;
  readonly glyphIndex: number;
  readonly offset: number;
};

export type SelectionRange = {
  readonly start: SelectionPoint;
  readonly end: SelectionPoint;
};

export type SelectionAnchor = {
  readonly x: number;
  readonly y: number;
};

const WHITESPACE = /\s/;
const POINT_HIT_TOLERANCE = 4;
const FULL_TURN = 360;
const RADIANS_PER_DEGREE = Math.PI / 180;

function clampOffset(offset: number, length: number): number {
  if (!Number.isFinite(offset)) return 0;
  return Math.min(length, Math.max(0, Math.round(offset)));
}

function comparePoints(left: SelectionPoint, right: SelectionPoint): number {
  if (left.pageIndex !== right.pageIndex) return left.pageIndex - right.pageIndex;
  if (left.glyphIndex !== right.glyphIndex) return left.glyphIndex - right.glyphIndex;
  return left.offset - right.offset;
}

export function normalizeSelection(start: SelectionPoint, end: SelectionPoint): SelectionRange {
  return comparePoints(start, end) <= 0 ? { start, end } : { start: end, end: start };
}

function boxDistanceSquared(box: TextBox, x: number, y: number): number {
  const dx = x < box.x ? box.x - x : x > box.x + box.width ? x - (box.x + box.width) : 0;
  const dy = y < box.y ? box.y - y : y > box.y + box.height ? y - (box.y + box.height) : 0;
  return dx * dx + dy * dy;
}

function nearestLine(
  layout: PageLayout,
  x: number,
  y: number,
): (typeof layout.lines)[number] | undefined {
  let best: (typeof layout.lines)[number] | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const line of layout.lines) {
    const distance = boxDistanceSquared(line.box, x, y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = line;
    }
  }
  return best;
}

function pointOnLine(
  layout: PageLayout,
  pageIndex: number,
  line: (typeof layout.lines)[number],
  x: number,
  y: number,
): SelectionPoint | undefined {
  if (line.glyphs.length === 0) return undefined;
  const reference = line.glyphs[0];
  if (reference === undefined) return undefined;
  const radians = (reference.angle % FULL_TURN) * RADIANS_PER_DEGREE;
  const alongX = Math.cos(radians);
  const alongY = Math.sin(radians);
  const pointAlong = x * alongX + y * alongY;
  let previousWord: LayoutGlyph | undefined;
  let firstWord: LayoutGlyph | undefined;
  for (const glyph of line.glyphs) {
    const start = glyph.x * alongX + glyph.y * alongY;
    const end = start + glyph.width;
    if (glyph.text.trim().length > 0) {
      if (firstWord === undefined) firstWord = glyph;
      if (pointAlong >= start && pointAlong <= end) {
        return {
          pageIndex,
          glyphIndex: glyph.index,
          offset: pointAlong < start + glyph.width / 2 ? 0 : glyph.text.length,
        };
      }
      if (pointAlong > end) previousWord = glyph;
      if (pointAlong < start) return { pageIndex, glyphIndex: glyph.index, offset: 0 };
    } else if (pointAlong >= start && pointAlong <= end) {
      if (previousWord !== undefined && pointAlong < start + glyph.width / 2) {
        return {
          pageIndex,
          glyphIndex: previousWord.index,
          offset: previousWord.text.length,
        };
      }
    }
  }
  if (previousWord !== undefined) {
    return {
      pageIndex,
      glyphIndex: previousWord.index,
      offset: previousWord.text.length,
    };
  }
  if (firstWord !== undefined) {
    return { pageIndex, glyphIndex: firstWord.index, offset: 0 };
  }
  return undefined;
}

export function pointToSelectionPoint(
  layout: PageLayout,
  pageIndex: number,
  x: number,
  y: number,
): SelectionPoint | undefined {
  if (layout.glyphs.length === 0) return undefined;
  const line = nearestLine(layout, x, y);
  if (line === undefined) return undefined;
  return pointOnLine(layout, pageIndex, line, x, y);
}

export function selectionAnchorAt(
  layout: PageLayout,
  pageIndex: number,
  x: number,
  y: number,
): SelectionPoint | undefined {
  if (layout.glyphs.length === 0) return undefined;
  const line = nearestLine(layout, x, y);
  if (line === undefined) return undefined;
  if (boxDistanceSquared(line.box, x, y) > POINT_HIT_TOLERANCE * POINT_HIT_TOLERANCE) {
    return undefined;
  }
  return pointOnLine(layout, pageIndex, line, x, y);
}

export function selectionBetweenPoints(
  layout: PageLayout,
  pageIndex: number,
  start: SelectionAnchor,
  end: SelectionAnchor,
): SelectionRange | undefined {
  const startPoint = selectionAnchorAt(layout, pageIndex, start.x, start.y);
  const endPoint = pointToSelectionPoint(layout, pageIndex, end.x, end.y);
  if (startPoint === undefined || endPoint === undefined) return undefined;
  return normalizeSelection(startPoint, endPoint);
}

export function selectionText(layout: PageLayout, range: SelectionRange): string {
  const { start, end } = normalizeSelection(range.start, range.end);
  let text = '';
  let previousLine = -1;
  let previousEndedSpace = false;
  for (let glyphIndex = start.glyphIndex; glyphIndex <= end.glyphIndex; glyphIndex += 1) {
    const glyph = layout.glyphs[glyphIndex];
    if (glyph === undefined) continue;
    const from = glyphIndex === start.glyphIndex ? clampOffset(start.offset, glyph.text.length) : 0;
    const to =
      glyphIndex === end.glyphIndex
        ? clampOffset(end.offset, glyph.text.length)
        : glyph.text.length;
    if (to <= from) continue;
    if (text.length > 0) {
      if (glyph.lineIndex !== previousLine) {
        text += '\n';
      } else if (glyph.spaceBefore && !previousEndedSpace && !glyph.text.startsWith(' ')) {
        text += ' ';
      }
    }
    const piece = glyph.text.slice(from, to);
    text += piece;
    previousLine = glyph.lineIndex;
    previousEndedSpace = piece.endsWith(' ');
  }
  return text.trim();
}

export function selectionBoxes(layout: PageLayout, range: SelectionRange): readonly TextBox[] {
  const { start, end } = normalizeSelection(range.start, range.end);
  const boxes: TextBox[] = [];
  let previousLine = -1;
  for (let glyphIndex = start.glyphIndex; glyphIndex <= end.glyphIndex; glyphIndex += 1) {
    const glyph = layout.glyphs[glyphIndex];
    if (glyph === undefined) continue;
    const length = glyph.text.length;
    if (length === 0) continue;
    const from = glyphIndex === start.glyphIndex ? clampOffset(start.offset, length) : 0;
    const to = glyphIndex === end.glyphIndex ? clampOffset(end.offset, length) : length;
    if (to <= from) continue;
    const startFraction = from / length;
    const endFraction = to / length;
    const radians = (glyph.angle % FULL_TURN) * RADIANS_PER_DEGREE;
    const alongX = Math.cos(radians);
    const alongY = Math.sin(radians);
    let box: TextBox;
    if (Math.abs(alongX) >= Math.abs(alongY)) {
      const start = alongX < 0 ? 1 - endFraction : startFraction;
      const end = alongX < 0 ? 1 - startFraction : endFraction;
      const left = glyph.box.x + glyph.box.width * start;
      const width = glyph.box.width * (end - start);
      if (width <= 0) continue;
      box = { x: left, y: glyph.box.y, width, height: glyph.box.height };
    } else {
      const start = alongY < 0 ? 1 - endFraction : startFraction;
      const end = alongY < 0 ? 1 - startFraction : endFraction;
      const bottom = glyph.box.y + glyph.box.height * start;
      const height = glyph.box.height * (end - start);
      if (height <= 0) continue;
      box = { x: glyph.box.x, y: bottom, width: glyph.box.width, height };
    }
    if (boxes.length > 0 && glyph.lineIndex === previousLine) {
      const last = boxes[boxes.length - 1];
      if (last !== undefined) {
        const leftEdge = Math.min(last.x, box.x);
        const rightEdge = Math.max(last.x + last.width, box.x + box.width);
        const bottomEdge = Math.min(last.y, box.y);
        const topEdge = Math.max(last.y + last.height, box.y + box.height);
        boxes[boxes.length - 1] = {
          x: leftEdge,
          y: bottomEdge,
          width: rightEdge - leftEdge,
          height: topEdge - bottomEdge,
        };
      }
    } else {
      boxes.push(box);
    }
    previousLine = glyph.lineIndex;
  }
  return boxes;
}

export function selectionDisplayRects(
  geometry: PageGeometry,
  layout: PageLayout,
  range: SelectionRange,
  boxes?: readonly TextBox[],
): readonly DisplayRect[] {
  return (boxes ?? selectionBoxes(layout, range)).map((box) =>
    pageRectToDisplay(geometry, {
      left: box.x,
      bottom: box.y,
      right: box.x + box.width,
      top: box.y + box.height,
    }),
  );
}

function isWordGlyph(glyph: LayoutGlyph): boolean {
  return glyph.text.trim().length > 0 && !WHITESPACE.test(glyph.text);
}

export function wordSelectionAt(
  layout: PageLayout,
  pageIndex: number,
  x: number,
  y: number,
): SelectionRange | undefined {
  const point = pointToSelectionPoint(layout, pageIndex, x, y);
  if (point === undefined) return undefined;
  const glyph = layout.glyphs[point.glyphIndex];
  if (glyph === undefined || !isWordGlyph(glyph)) return undefined;
  const line = layout.lines[glyph.lineIndex];
  if (
    line === undefined ||
    boxDistanceSquared(line.box, x, y) > POINT_HIT_TOLERANCE * POINT_HIT_TOLERANCE
  ) {
    return undefined;
  }
  let first = point.glyphIndex;
  let last = point.glyphIndex;
  while (first > 0) {
    const candidate = layout.glyphs[first - 1];
    const current = layout.glyphs[first];
    if (
      candidate === undefined ||
      current === undefined ||
      candidate.lineIndex !== current.lineIndex ||
      current.spaceBefore ||
      !isWordGlyph(candidate)
    ) {
      break;
    }
    first -= 1;
  }
  while (last + 1 < layout.glyphs.length) {
    const candidate = layout.glyphs[last + 1];
    const current = layout.glyphs[last];
    if (
      candidate === undefined ||
      current === undefined ||
      candidate.lineIndex !== current.lineIndex ||
      candidate.spaceBefore ||
      !isWordGlyph(candidate)
    ) {
      break;
    }
    last += 1;
  }
  const firstGlyph = layout.glyphs[first];
  const lastGlyph = layout.glyphs[last];
  if (firstGlyph === undefined || lastGlyph === undefined) return undefined;
  return normalizeSelection(
    { pageIndex, glyphIndex: first, offset: 0 },
    { pageIndex, glyphIndex: last, offset: lastGlyph.text.length },
  );
}
