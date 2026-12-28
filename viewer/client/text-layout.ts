import { type DisplayRect, type PageGeometry, pageRectToDisplay } from './page-geometry.ts';
import {
  createNormalizeBudget,
  isHighSurrogate,
  normalizeLineGlyphs,
  normalizeQueryValue,
  normalizeTextValue,
  type NormalizeBudget,
  type NormalizedToken,
} from './text-normalize.ts';

export type PageGlyphInput = {
  readonly text: string | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height?: number;
  readonly angle?: number;
};

export type TextBox = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type LayoutGlyph = {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly index: number;
  readonly lineIndex: number;
  readonly columnIndex: number;
  readonly spaceBefore: boolean;
  readonly box: TextBox;
};

export type LayoutLine = {
  readonly index: number;
  readonly columnIndex: number;
  readonly y: number;
  readonly glyphs: readonly LayoutGlyph[];
  readonly text: string;
  readonly box: TextBox;
};

export type GlyphCharRef = {
  readonly glyphIndex: number;
  readonly offset: number;
};

export type PageLayout = {
  readonly glyphs: readonly LayoutGlyph[];
  readonly lines: readonly LayoutLine[];
  readonly columns: number;
  readonly searchText: string;
  readonly searchMap: readonly (readonly GlyphCharRef[] | undefined)[];
  readonly truncated: boolean;
};

export type PageLayoutOptions = {
  readonly maxSearchChars?: number;
  readonly maxColumns?: number;
  readonly search?: boolean;
};

export type SearchMatch = {
  readonly pageIndex: number;
  readonly start: number;
  readonly length: number;
  readonly boxes: readonly TextBox[];
};

export type SearchPageResult = {
  readonly matches: readonly SearchMatch[];
  readonly truncated: boolean;
};

type WorkingGlyph = {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number | undefined;
  readonly angle: number;
  readonly along: number;
  readonly across: number;
};

type WorkingLine = {
  readonly y: number;
  readonly glyphs: WorkingGlyph[];
};

type Block =
  | {
      readonly kind: 'column';
      readonly columnIndex: number;
      readonly top: number;
      readonly left: number;
      readonly lines: readonly WorkingLine[];
    }
  | {
      readonly kind: 'full';
      readonly columnIndex: number;
      readonly top: number;
      readonly left: number;
      readonly lines: readonly WorkingLine[];
    };

const LINE_Y_TOLERANCE = 2.5;
const COLUMN_GAP_FACTOR = 2.5;
const MIN_COLUMN_GAP = 8;
const SPANNING_LINE_RATIO = 0.6;
const SPACE_GAP_FACTOR = 0.25;
const MIN_SPACE_GAP = 0.8;
const LINE_HEIGHT_FACTOR = 0.8;
const SINGLE_LINE_HEIGHT_FACTOR = 1.6;
const MIN_LINE_HEIGHT = 4;
const MAX_BOX_HEIGHT = 512;
const MAX_HEIGHT_WIDTH_FACTOR = 16;
const DESCENDER_FACTOR = 0.18;
const MIN_COLUMN_LINES = 2;
const MAX_MATCHES_PER_PAGE = 500;
const MAX_COLUMNS = 64;
const DEFAULT_MAX_SEARCH_CHARS = 100_000;
const FULL_TURN = 360;
const ANGLE_PRECISION = 1_000_000;
const WORD_CHAR = /[\p{L}\p{N}]/u;

export function normalizeText(value: string): string {
  return normalizeTextValue(value);
}

export function normalizeQuery(query: string): string {
  return normalizeQueryValue(query);
}

function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  const low = sorted[middle - 1];
  const high = sorted[middle];
  if (low === undefined || high === undefined) return undefined;
  return (low + high) / 2;
}

function normalizeAngle(value: number): number {
  const normalized = ((value % FULL_TURN) + FULL_TURN) % FULL_TURN;
  const rounded = Math.round(normalized * ANGLE_PRECISION) / ANGLE_PRECISION;
  return rounded >= FULL_TURN ? 0 : rounded;
}

function prepareGlyphs(input: readonly PageGlyphInput[]): WorkingGlyph[] {
  const glyphs: WorkingGlyph[] = [];
  for (const glyph of input) {
    if (glyph.text === undefined || glyph.text.length === 0) continue;
    if (
      !Number.isFinite(glyph.x) ||
      !Number.isFinite(glyph.y) ||
      !Number.isFinite(glyph.width) ||
      glyph.width < 0
    ) {
      continue;
    }
    const height =
      glyph.height !== undefined && Number.isFinite(glyph.height) && glyph.height > 0
        ? Math.min(glyph.height, MAX_BOX_HEIGHT)
        : undefined;
    const angle =
      glyph.angle !== undefined && Number.isFinite(glyph.angle) ? normalizeAngle(glyph.angle) : 0;
    const radians = (angle * Math.PI) / 180;
    const cosine = Math.cos(radians);
    const sine = Math.sin(radians);
    glyphs.push({
      text: glyph.text,
      x: glyph.x,
      y: glyph.y,
      width: glyph.width,
      height,
      angle,
      along: glyph.x * cosine + glyph.y * sine,
      across: -glyph.x * sine + glyph.y * cosine,
    });
  }
  return glyphs;
}

function columnGapThreshold(glyphs: readonly WorkingGlyph[]): number {
  const widths: number[] = [];
  for (const glyph of glyphs) {
    if (glyph.text.trim().length > 0) widths.push(glyph.width);
  }
  const medianWidth = median(widths) ?? 0;
  return Math.max(MIN_COLUMN_GAP, medianWidth * COLUMN_GAP_FACTOR);
}

function lineBounds(line: WorkingLine): { readonly left: number; readonly right: number } {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  for (const glyph of line.glyphs) {
    left = Math.min(left, glyph.along);
    right = Math.max(right, glyph.along + glyph.width);
  }
  return { left, right };
}

function lowerBound(values: readonly number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const value = values[middle] ?? Number.POSITIVE_INFINITY;
    if (value < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function upperBound(values: readonly number[], target: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    const value = values[middle] ?? Number.POSITIVE_INFINITY;
    if (value <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function lineHasInternalGap(line: WorkingLine, minGap: number): boolean {
  let reach = Number.NEGATIVE_INFINITY;
  for (const glyph of line.glyphs) {
    const start = glyph.along;
    const end = glyph.along + glyph.width;
    if (reach !== Number.NEGATIVE_INFINITY && start - reach > minGap) return true;
    if (end > reach) reach = end;
  }
  return false;
}

function findColumnCuts(
  glyphs: readonly WorkingGlyph[],
  minGap: number,
  maxCuts: number,
): number[] {
  if (glyphs.length < 4 || maxCuts <= 0) return [];
  const intervals: { readonly start: number; readonly end: number }[] = [];
  for (const glyph of glyphs) {
    intervals.push({ start: glyph.along, end: glyph.along + glyph.width });
  }
  intervals.sort((a, b) => a.start - b.start);
  const merged: { start: number; end: number }[] = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last === undefined || interval.start > last.end) {
      merged.push({ ...interval });
    } else if (interval.end > last.end) {
      last.end = interval.end;
    }
  }
  const centers = glyphs.map((glyph) => glyph.along + glyph.width / 2).sort((a, b) => a - b);
  const cuts: number[] = [];
  for (let index = 1; index < merged.length; index += 1) {
    const previous = merged[index - 1];
    const next = merged[index];
    if (previous === undefined || next === undefined) continue;
    const gap = next.start - previous.end;
    if (gap < minGap) continue;
    const leftCount = lowerBound(centers, previous.end);
    const rightCount = centers.length - upperBound(centers, next.start);
    if (leftCount >= 2 && rightCount >= 2) {
      cuts.push((previous.end + next.start) / 2);
      if (cuts.length >= maxCuts) break;
    }
  }
  return cuts;
}

function groupIntoLines(glyphs: readonly WorkingGlyph[]): WorkingLine[] {
  const sorted = [...glyphs].sort((a, b) => {
    const byY = b.across - a.across;
    if (Math.abs(byY) > 0.0001) return byY;
    return a.along - b.along;
  });
  const lines: WorkingLine[] = [];
  let current: WorkingLine | undefined;
  for (const glyph of sorted) {
    if (current === undefined || Math.abs(current.y - glyph.across) > LINE_Y_TOLERANCE) {
      current = { y: glyph.across, glyphs: [glyph] };
      lines.push(current);
    } else {
      current.glyphs.push(glyph);
    }
  }
  for (const line of lines) line.glyphs.sort((a, b) => a.along - b.along);
  return lines;
}

function lineHeightForColumn(lines: readonly WorkingLine[]): number {
  const explicitHeights: number[] = [];
  const widths: number[] = [];
  for (const line of lines) {
    for (const glyph of line.glyphs) {
      if (glyph.height !== undefined) explicitHeights.push(glyph.height);
      if (glyph.text.trim().length > 0) widths.push(glyph.width);
    }
  }
  const medianWidth = median(widths);
  let fontHeight: number;
  if (explicitHeights.length > 0) {
    fontHeight = median(explicitHeights) ?? MIN_LINE_HEIGHT;
  } else {
    const width = medianWidth ?? MIN_LINE_HEIGHT;
    fontHeight = Math.min(width * SINGLE_LINE_HEIGHT_FACTOR, MAX_BOX_HEIGHT);
  }
  if (medianWidth !== undefined && medianWidth > 0) {
    fontHeight = Math.min(fontHeight, medianWidth * MAX_HEIGHT_WIDTH_FACTOR);
  }
  fontHeight = Math.min(fontHeight, MAX_BOX_HEIGHT);
  let spacingHeight: number | undefined;
  if (lines.length >= 2) {
    const deltas: number[] = [];
    for (let index = 1; index < lines.length; index += 1) {
      const previous = lines[index - 1];
      const current = lines[index];
      if (previous === undefined || current === undefined) continue;
      const delta = previous.y - current.y;
      if (delta > LINE_Y_TOLERANCE) deltas.push(delta);
    }
    const medianDelta = median(deltas);
    if (medianDelta !== undefined) spacingHeight = medianDelta * LINE_HEIGHT_FACTOR;
  }
  const capped = spacingHeight === undefined ? fontHeight : Math.min(spacingHeight, fontHeight);
  return Math.max(MIN_LINE_HEIGHT, capped);
}

function hasSpaceBefore(
  glyph: WorkingGlyph,
  previous: WorkingGlyph | undefined,
  threshold: number,
): boolean {
  if (previous === undefined) return false;
  if (glyph.text.startsWith(' ') || previous.text.endsWith(' ')) return false;
  const gap = glyph.along - (previous.along + previous.width);
  return gap > threshold;
}

type CoverageEvent = {
  readonly x: number;
  readonly delta: number;
};

function lineRunEvents(line: WorkingLine, minGap: number, events: CoverageEvent[]): void {
  let runStart: number | undefined;
  let runEnd = Number.NEGATIVE_INFINITY;
  for (const glyph of line.glyphs) {
    const start = glyph.along;
    const end = glyph.along + glyph.width;
    if (runStart === undefined) {
      runStart = start;
      runEnd = end;
    } else if (start - runEnd > minGap) {
      if (runEnd > runStart) {
        events.push({ x: runStart, delta: 1 });
        events.push({ x: runEnd, delta: -1 });
      }
      runStart = start;
      runEnd = end;
    } else if (end > runEnd) {
      runEnd = end;
    }
  }
  if (runStart !== undefined && runEnd > runStart) {
    events.push({ x: runStart, delta: 1 });
    events.push({ x: runEnd, delta: -1 });
  }
}

function findLineSupportCuts(
  lines: readonly WorkingLine[],
  minGap: number,
  maxCuts: number,
): number[] {
  if (lines.length < MIN_COLUMN_LINES || maxCuts <= 0) return [];
  const events: CoverageEvent[] = [];
  for (const line of lines) lineRunEvents(line, minGap, events);
  if (events.length === 0) return [];
  events.sort((a, b) => a.x - b.x);
  const segments: { readonly start: number; readonly end: number; readonly coverage: number }[] =
    [];
  let coverage = 0;
  let index = 0;
  let position = events[0]?.x ?? 0;
  while (index < events.length) {
    const x = events[index]?.x ?? position;
    if (x > position) segments.push({ start: position, end: x, coverage });
    while (index < events.length && (events[index]?.x ?? Number.NaN) === x) {
      coverage += events[index]?.delta ?? 0;
      index += 1;
    }
    position = x;
  }
  const cuts: number[] = [];
  let segmentIndex = 0;
  while (segmentIndex < segments.length) {
    const segment = segments[segmentIndex];
    if (segment === undefined || segment.coverage >= MIN_COLUMN_LINES) break;
    segmentIndex += 1;
  }
  while (segmentIndex < segments.length) {
    let next = segmentIndex + 1;
    while (next < segments.length) {
      const segment = segments[next];
      if (segment === undefined || segment.coverage < MIN_COLUMN_LINES) break;
      next += 1;
    }
    let lowEnd = next;
    while (lowEnd < segments.length) {
      const segment = segments[lowEnd];
      if (segment === undefined || segment.coverage >= MIN_COLUMN_LINES) break;
      lowEnd += 1;
    }
    if (lowEnd < segments.length) {
      const first = segments[next];
      const last = segments[lowEnd - 1];
      if (first !== undefined && last !== undefined && last.end - first.start >= minGap) {
        cuts.push((first.start + last.end) / 2);
        if (cuts.length >= maxCuts) break;
      }
    }
    segmentIndex = lowEnd;
  }
  return cuts;
}

function buildBlocks(
  working: readonly WorkingGlyph[],
  allLines: readonly WorkingLine[],
  minGap: number,
  maxColumns: number,
): { readonly blocks: readonly Block[]; readonly columns: number } {
  if (working.length < 4 || allLines.length === 0) {
    return {
      blocks: [
        { kind: 'column', columnIndex: 0, top: allLines[0]?.y ?? 0, left: 0, lines: allLines },
      ],
      columns: 1,
    };
  }
  let overallLeft = Number.POSITIVE_INFINITY;
  let overallRight = Number.NEGATIVE_INFINITY;
  for (const glyph of working) {
    overallLeft = Math.min(overallLeft, glyph.along);
    overallRight = Math.max(overallRight, glyph.along + glyph.width);
  }
  const overallSpan = overallRight - overallLeft;
  const spanningLines: WorkingLine[] = [];
  const bodyGlyphs: WorkingGlyph[] = [];
  const maxCuts = Math.max(0, maxColumns - 1);
  const supportCuts = findLineSupportCuts(allLines, minGap, maxCuts);
  let cuts: number[];
  if (supportCuts.length > 0) {
    cuts = supportCuts;
    for (const line of allLines) {
      const bounds = lineBounds(line);
      const continuous = !lineHasInternalGap(line, minGap);
      const cutIndex = lowerBound(cuts, bounds.left);
      const cut = cuts[cutIndex];
      const crosses = cut !== undefined && cut <= bounds.right;
      if (continuous && crosses) {
        spanningLines.push(line);
      } else {
        for (const glyph of line.glyphs) bodyGlyphs.push(glyph);
      }
    }
  } else {
    for (const line of allLines) {
      const bounds = lineBounds(line);
      const lineSpan = bounds.right - bounds.left;
      const continuous = !lineHasInternalGap(line, minGap);
      const spansBoth = continuous && lineSpan >= overallSpan * SPANNING_LINE_RATIO;
      if (spansBoth && line.glyphs.length >= 2) {
        spanningLines.push(line);
      } else {
        for (const glyph of line.glyphs) bodyGlyphs.push(glyph);
      }
    }
    cuts = findColumnCuts(bodyGlyphs, minGap, maxCuts);
  }
  if (cuts.length === 0) {
    return {
      blocks: [
        {
          kind: 'column',
          columnIndex: 0,
          top: allLines[0]?.y ?? 0,
          left: overallLeft,
          lines: allLines,
        },
      ],
      columns: 1,
    };
  }
  const columns = cuts.length + 1;
  const columnGlyphs: WorkingGlyph[][] = Array.from({ length: columns }, () => []);
  for (const glyph of bodyGlyphs) {
    const center = glyph.along + glyph.width / 2;
    const column = lowerBound(cuts, center);
    const bucket = columnGlyphs[column] ?? columnGlyphs[columnGlyphs.length - 1];
    bucket?.push(glyph);
  }
  const blocks: Block[] = [];
  for (let columnIndex = 0; columnIndex < columns; columnIndex += 1) {
    const lines = groupIntoLines(columnGlyphs[columnIndex] ?? []);
    if (lines.length === 0) continue;
    const first = lines[0];
    if (first === undefined) continue;
    let left = Number.POSITIVE_INFINITY;
    for (const line of lines) left = Math.min(left, lineBounds(line).left);
    blocks.push({
      kind: 'column',
      columnIndex,
      top: first.y,
      left,
      lines,
    });
  }
  for (const line of spanningLines) {
    blocks.push({
      kind: 'full',
      columnIndex: -1,
      top: line.y,
      left: lineBounds(line).left,
      lines: [line],
    });
  }
  let columnTop = Number.NEGATIVE_INFINITY;
  for (const block of blocks) {
    if (block.kind === 'column') columnTop = Math.max(columnTop, block.top);
  }
  blocks.sort((left, right) => {
    const leftTop = left.kind === 'column' ? columnTop : left.top;
    const rightTop = right.kind === 'column' ? columnTop : right.top;
    if (Math.abs(rightTop - leftTop) > 0.0001) return rightTop - leftTop;
    if (left.kind !== right.kind) return left.kind === 'full' ? -1 : 1;
    if (left.kind === 'column' && right.kind === 'column') {
      if (Math.abs(left.left - right.left) > 0.0001) return left.left - right.left;
      return left.columnIndex - right.columnIndex;
    }
    return left.left - right.left;
  });
  return { blocks, columns };
}

function textBoxForGlyph(glyph: WorkingGlyph, height: number): TextBox {
  const radians = (glyph.angle * Math.PI) / 180;
  const alongX = Math.cos(radians);
  const alongY = Math.sin(radians);
  const acrossX = -alongY;
  const acrossY = alongX;
  const low = -height * DESCENDER_FACTOR;
  const high = height - height * DESCENDER_FACTOR;
  const x0 = glyph.x + acrossX * low;
  const y0 = glyph.y + acrossY * low;
  const x1 = glyph.x + alongX * glyph.width + acrossX * low;
  const y1 = glyph.y + alongY * glyph.width + acrossY * low;
  const x2 = glyph.x + acrossX * high;
  const y2 = glyph.y + acrossY * high;
  const x3 = glyph.x + alongX * glyph.width + acrossX * high;
  const y3 = glyph.y + alongY * glyph.width + acrossY * high;
  const minX = Math.min(x0, x1, x2, x3);
  const maxX = Math.max(x0, x1, x2, x3);
  const minY = Math.min(y0, y1, y2, y3);
  const maxY = Math.max(y0, y1, y2, y3);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function lineTokens(line: LayoutLine, budget: NormalizeBudget): NormalizedToken[] {
  return normalizeLineGlyphs(
    line.glyphs.map((glyph) => ({
      text: glyph.text,
      glyphIndex: glyph.index,
      spaceBefore: glyph.spaceBefore,
    })),
    budget,
  );
}

export function buildSelectionLayout(
  input: readonly PageGlyphInput[],
  options: Omit<PageLayoutOptions, 'search'> = {},
): PageLayout {
  return buildPageLayout(input, { ...options, search: false });
}

export function buildPageLayout(
  input: readonly PageGlyphInput[],
  options: PageLayoutOptions = {},
): PageLayout {
  const includeSearch = options.search !== false;
  const maxSearchChars = includeSearch
    ? Math.max(0, Math.floor(options.maxSearchChars ?? DEFAULT_MAX_SEARCH_CHARS))
    : 0;
  const maxColumns = Math.max(1, Math.floor(options.maxColumns ?? MAX_COLUMNS));
  const working = prepareGlyphs(input);
  const byAngle = new Map<number, WorkingGlyph[]>();
  for (const glyph of working) {
    const group = byAngle.get(glyph.angle);
    if (group === undefined) byAngle.set(glyph.angle, [glyph]);
    else group.push(glyph);
  }
  const angles = [...byAngle.keys()].sort((a, b) => a - b);
  const lines: LayoutLine[] = [];
  const layoutGlyphs: LayoutGlyph[] = [];
  let lineIndex = 0;
  let columns = 1;
  for (const angle of angles) {
    const glyphs = byAngle.get(angle) ?? [];
    const allLines = groupIntoLines(glyphs);
    const minGap = columnGapThreshold(glyphs);
    const layout = buildBlocks(glyphs, allLines, minGap, maxColumns);
    columns = Math.max(columns, layout.columns);
    for (const block of layout.blocks) {
      const height = lineHeightForColumn(block.lines);
      for (const line of block.lines) {
        if (line.glyphs.length === 0) continue;
        const widths = line.glyphs
          .filter((glyph) => glyph.text.trim().length > 0)
          .map((glyph) => glyph.width);
        const medianWidth = median(widths) ?? 0;
        const spaceThreshold = Math.max(MIN_SPACE_GAP, medianWidth * SPACE_GAP_FACTOR);
        const glyphList: LayoutGlyph[] = [];
        let previous: WorkingGlyph | undefined;
        let text = '';
        let left = Number.POSITIVE_INFINITY;
        let bottom = Number.POSITIVE_INFINITY;
        let right = Number.NEGATIVE_INFINITY;
        let top = Number.NEGATIVE_INFINITY;
        for (const glyph of line.glyphs) {
          const spaceBefore = hasSpaceBefore(glyph, previous, spaceThreshold);
          const index = layoutGlyphs.length;
          const box = textBoxForGlyph(glyph, height);
          const placed: LayoutGlyph = {
            text: glyph.text,
            x: glyph.x,
            y: glyph.y,
            width: glyph.width,
            height: glyph.height ?? height,
            angle: glyph.angle,
            index,
            lineIndex,
            columnIndex: block.columnIndex,
            spaceBefore,
            box,
          };
          glyphList.push(placed);
          layoutGlyphs.push(placed);
          text += spaceBefore ? ` ${glyph.text}` : glyph.text;
          left = Math.min(left, box.x);
          bottom = Math.min(bottom, box.y);
          right = Math.max(right, box.x + box.width);
          top = Math.max(top, box.y + box.height);
          previous = glyph;
        }
        if (!Number.isFinite(left) || !Number.isFinite(bottom)) continue;
        lines.push({
          index: lineIndex,
          columnIndex: block.columnIndex,
          y: line.y,
          glyphs: glyphList,
          text,
          box: {
            x: left,
            y: bottom,
            width: right - left,
            height: top - bottom,
          },
        });
        lineIndex += 1;
      }
    }
  }
  if (!includeSearch) {
    return {
      glyphs: layoutGlyphs,
      lines,
      columns,
      searchText: '',
      searchMap: [],
      truncated: false,
    };
  }
  const searchMap: (readonly GlyphCharRef[] | undefined)[] = [];
  let searchText = '';
  let lastWasSpace = true;
  let suppressSpace = false;
  let truncated = false;
  const appendChar = (char: string, refs: readonly GlyphCharRef[] | undefined): boolean => {
    if (
      searchText.length >= maxSearchChars ||
      (searchText.length + 1 === maxSearchChars && isHighSurrogate(char.charCodeAt(0)))
    ) {
      truncated = true;
      return false;
    }
    searchText += char;
    searchMap.push(refs);
    return true;
  };
  const appendSpace = (): boolean => {
    if (suppressSpace || lastWasSpace || searchText.length === 0) return true;
    if (!appendChar(' ', undefined)) return false;
    lastWasSpace = true;
    return true;
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const tokenBudget = createNormalizeBudget(Math.max(0, maxSearchChars - searchText.length + 1));
    const tokens = lineTokens(line, tokenBudget);
    if (index > 0) {
      const firstToken = tokens.find((token) => token.refs !== undefined);
      const joinsHyphen =
        firstToken !== undefined &&
        WORD_CHAR.test(firstToken.char) &&
        searchText.endsWith('-') &&
        WORD_CHAR.test(searchText.charAt(searchText.length - 2));
      if (joinsHyphen) {
        searchText = searchText.slice(0, -1);
        searchMap.pop();
        suppressSpace = true;
        lastWasSpace = false;
      } else {
        if (!appendSpace()) break;
        suppressSpace = false;
      }
    }
    let stopped = false;
    for (const token of tokens) {
      if (token.refs === undefined) {
        if (!appendSpace()) {
          stopped = true;
          break;
        }
        continue;
      }
      suppressSpace = false;
      if (!appendChar(token.char, token.refs)) {
        stopped = true;
        break;
      }
      lastWasSpace = false;
    }
    if (tokenBudget.truncated) truncated = true;
    if (stopped || tokenBudget.truncated) break;
  }
  if (truncated) {
    let end = searchText.length;
    while (end > 0 && searchText.charAt(end - 1) === ' ') end -= 1;
    if (end < searchText.length) {
      searchText = searchText.slice(0, end);
      searchMap.length = end;
    }
  }
  return {
    glyphs: layoutGlyphs,
    lines,
    columns,
    searchText,
    searchMap,
    truncated,
  };
}

function boxesForRange(layout: PageLayout, start: number, length: number): readonly TextBox[] {
  const groups = new Map<number, { left: number; bottom: number; right: number; top: number }>();
  const visited = new Set<number>();
  for (let index = start; index < start + length; index += 1) {
    const references = layout.searchMap[index];
    if (references === undefined) continue;
    for (const reference of references) {
      if (visited.has(reference.glyphIndex)) continue;
      visited.add(reference.glyphIndex);
      const glyph = layout.glyphs[reference.glyphIndex];
      if (glyph === undefined) continue;
      const box = glyph.box;
      const existing = groups.get(glyph.lineIndex);
      if (existing === undefined) {
        groups.set(glyph.lineIndex, {
          left: box.x,
          bottom: box.y,
          right: box.x + box.width,
          top: box.y + box.height,
        });
      } else {
        existing.left = Math.min(existing.left, box.x);
        existing.bottom = Math.min(existing.bottom, box.y);
        existing.right = Math.max(existing.right, box.x + box.width);
        existing.top = Math.max(existing.top, box.y + box.height);
      }
    }
  }
  return [...groups.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, group]) => ({
      x: group.left,
      y: group.bottom,
      width: group.right - group.left,
      height: group.top - group.bottom,
    }));
}

export function searchPageWithStatus(
  layout: PageLayout,
  query: string,
  pageIndex = 0,
): SearchPageResult {
  const needle = normalizeQuery(query);
  if (needle.length === 0) return { matches: [], truncated: false };
  const matches: SearchMatch[] = [];
  let from = 0;
  while (matches.length < MAX_MATCHES_PER_PAGE) {
    const start = layout.searchText.indexOf(needle, from);
    if (start < 0) return { matches, truncated: false };
    matches.push({
      pageIndex,
      start,
      length: needle.length,
      boxes: boxesForRange(layout, start, needle.length),
    });
    from = start + 1;
  }
  return {
    matches,
    truncated: layout.searchText.indexOf(needle, from) >= 0,
  };
}

export function searchPage(
  layout: PageLayout,
  query: string,
  pageIndex = 0,
): readonly SearchMatch[] {
  return searchPageWithStatus(layout, query, pageIndex).matches;
}

export function searchPages(
  pages: readonly { readonly pageIndex: number; readonly layout: PageLayout }[],
  query: string,
): readonly SearchMatch[] {
  const matches: SearchMatch[] = [];
  for (const page of pages) {
    for (const match of searchPage(page.layout, query, page.pageIndex)) {
      matches.push(match);
    }
  }
  return matches;
}

export function highlightRects(
  geometry: PageGeometry,
  boxes: readonly TextBox[],
): readonly DisplayRect[] {
  return boxes.map((box) =>
    pageRectToDisplay(geometry, {
      left: box.x,
      bottom: box.y,
      right: box.x + box.width,
      top: box.y + box.height,
    }),
  );
}
