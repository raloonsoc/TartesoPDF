import type { LayoutGlyph, PageLayout, SearchMatch } from './text-layout.ts';

const MAX_BEFORE = 40;
const MAX_AFTER = 80;
const ELLIPSIS = '…';
const HYPHENATED_END = /\p{L}-$/u;

export type MatchSnippet = {
  readonly before: string;
  readonly hit: string;
  readonly after: string;
};

function joinGlyph(text: string, glyph: LayoutGlyph, previous: LayoutGlyph | undefined): string {
  if (previous === undefined) return glyph.text;
  if (previous.lineIndex === glyph.lineIndex) {
    return glyph.spaceBefore ? `${text} ${glyph.text}` : text + glyph.text;
  }
  return HYPHENATED_END.test(text) ? text.slice(0, -1) + glyph.text : `${text} ${glyph.text}`;
}

function glyphRange(
  layout: PageLayout,
  match: SearchMatch,
): { readonly first: number; readonly last: number } | undefined {
  let first = Number.POSITIVE_INFINITY;
  let last = Number.NEGATIVE_INFINITY;
  for (const references of layout.searchMap.slice(match.start, match.start + match.length)) {
    for (const { glyphIndex } of references ?? []) {
      first = Math.min(first, glyphIndex);
      last = Math.max(last, glyphIndex);
    }
  }
  return first <= last ? { first, last } : undefined;
}

export function matchSnippet(layout: PageLayout, match: SearchMatch): MatchSnippet {
  const range = glyphRange(layout, match);
  if (range === undefined) return { before: '', hit: '', after: '' };
  const start = Math.max(0, range.first - MAX_BEFORE);
  const end = Math.min(layout.glyphs.length, range.last + 1 + MAX_AFTER);
  let text = '';
  let hitStart = 0;
  let hitEnd = 0;
  let previous: LayoutGlyph | undefined;
  for (const glyph of layout.glyphs.slice(start, end)) {
    text = joinGlyph(text, glyph, previous);
    if (glyph.index === range.first) hitStart = text.length - glyph.text.length;
    if (glyph.index === range.last) hitEnd = text.length;
    previous = glyph;
  }
  return {
    before: clipStart(collapseSpaces(text.slice(0, hitStart)), start > 0),
    hit: collapseSpaces(text.slice(hitStart, hitEnd)),
    after: clipEnd(collapseSpaces(text.slice(hitEnd)), end < layout.glyphs.length),
  };
}

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ');
}

function clipStart(text: string, isPartial: boolean): string {
  if (!isPartial && text.length <= MAX_BEFORE) return text;
  const tail = text.slice(-(MAX_BEFORE - ELLIPSIS.length));
  return ELLIPSIS + tail.slice(tail.indexOf(' ') + 1);
}

function clipEnd(text: string, isPartial: boolean): string {
  if (!isPartial && text.length <= MAX_AFTER) return text;
  const head = text.slice(0, MAX_AFTER - ELLIPSIS.length);
  const lastSpace = head.lastIndexOf(' ');
  return (lastSpace > 0 ? head.slice(0, lastSpace) : head) + ELLIPSIS;
}
