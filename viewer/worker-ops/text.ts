import type { PageText, PageTextGlyph } from '../../src/content/page-text.ts';
import { PageError, type OpenedDocument } from '../../src/render/open-document.ts';
import {
  MAX_TEXT_CHUNK_BYTES,
  MAX_TEXT_GLYPHS,
  type WorkerOperation,
  type WorkerTextChunk,
  type WorkerTextGlyph,
} from '../worker-protocol.ts';

const MAX_GLYPH_TEXT_LENGTH = 32;
const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;
const MAX_WRAPPER_BYTES = 512;
const MAX_PAYLOAD_BYTES = MAX_TEXT_CHUNK_BYTES - MAX_WRAPPER_BYTES;
const MAX_CACHED_PAGES = 4;
const MAX_CACHED_GLYPHS = 150_000;
const encoder = new TextEncoder();

type TextSource = Pick<OpenedDocument, 'pageText'>;

type CachedPageText = {
  readonly page: number;
  readonly glyphs: readonly WorkerTextGlyph[];
  readonly truncated: boolean;
  readonly completion: 'complete' | 'partial';
};

type PageTextCache = {
  readonly pages: Map<number, CachedPageText>;
  glyphCount: number;
};

const caches = new WeakMap<TextSource, PageTextCache>();

export function truncateGlyphText(text: string): {
  readonly text: string;
  readonly truncated: boolean;
} {
  if (text.length <= MAX_GLYPH_TEXT_LENGTH) return { text, truncated: false };
  let end = MAX_GLYPH_TEXT_LENGTH;
  const last = text.charCodeAt(end - 1);
  const next = text.charCodeAt(end);
  if (
    last >= HIGH_SURROGATE_START &&
    last <= HIGH_SURROGATE_END &&
    next >= LOW_SURROGATE_START &&
    next <= LOW_SURROGATE_END
  ) {
    end -= 1;
  }
  return { text: text.slice(0, end), truncated: true };
}

function parseTextPayload(payload: unknown): { readonly page: number; readonly cursor: number } {
  if (typeof payload !== 'object' || payload === null) {
    throw new PageError('Petición de texto no válida');
  }
  if (
    !('page' in payload) ||
    typeof payload.page !== 'number' ||
    !Number.isInteger(payload.page) ||
    payload.page < 0
  ) {
    throw new PageError('Petición de texto no válida');
  }
  let cursor = 0;
  if ('cursor' in payload && payload.cursor !== undefined) {
    if (
      typeof payload.cursor !== 'number' ||
      !Number.isInteger(payload.cursor) ||
      payload.cursor < 0 ||
      payload.cursor > MAX_TEXT_GLYPHS
    ) {
      throw new PageError('Cursor de texto no válido');
    }
    cursor = payload.cursor;
  }
  return { page: payload.page, cursor };
}

function convertGlyphs(text: PageText): {
  readonly glyphs: WorkerTextGlyph[];
  readonly truncated: boolean;
} {
  let textTruncated = false;
  const glyphs: WorkerTextGlyph[] = text.glyphs.map((glyph: PageTextGlyph) => {
    let glyphText: string | null = null;
    if (glyph.text !== undefined) {
      const cut = truncateGlyphText(glyph.text);
      if (cut.truncated) textTruncated = true;
      glyphText = cut.text;
    }
    return {
      text: glyphText,
      x: glyph.x,
      y: glyph.y,
      width: glyph.width,
      height: glyph.height,
      angle: glyph.angle,
    };
  });
  return { glyphs, truncated: text.truncated || textTruncated };
}

function cacheOf(document: TextSource): PageTextCache {
  let cache = caches.get(document);
  if (cache === undefined) {
    cache = { pages: new Map(), glyphCount: 0 };
    caches.set(document, cache);
  }
  return cache;
}

function loadPageText(document: TextSource, page: number): CachedPageText {
  const cache = cacheOf(document);
  const existing = cache.pages.get(page);
  if (existing !== undefined) {
    cache.pages.delete(page);
    cache.pages.set(page, existing);
    return existing;
  }
  const text = document.pageText(page, MAX_TEXT_GLYPHS);
  const converted = convertGlyphs(text);
  const cached: CachedPageText = {
    page,
    glyphs: converted.glyphs,
    truncated: converted.truncated,
    completion: text.completion.kind,
  };
  cache.pages.set(page, cached);
  cache.glyphCount += cached.glyphs.length;
  while (cache.pages.size > MAX_CACHED_PAGES || cache.glyphCount > MAX_CACHED_GLYPHS) {
    const oldest = cache.pages.keys().next();
    if (oldest.done === true || oldest.value === page) break;
    const entry = cache.pages.get(oldest.value);
    if (entry !== undefined) cache.glyphCount -= entry.glyphs.length;
    cache.pages.delete(oldest.value);
  }
  return cached;
}

function chunkBody(
  page: number,
  fragments: readonly string[],
  truncated: boolean,
  completion: 'complete' | 'partial',
  nextCursor: number | null,
): string {
  const cursor = nextCursor === null ? 'null' : String(nextCursor);
  return (
    `{"page":${page},"glyphs":[${fragments.join(',')}],"truncated":${truncated},` +
    `"completion":"${completion}","nextCursor":${cursor}}`
  );
}

export function runText(document: TextSource, payload: unknown): WorkerTextChunk {
  const { page, cursor } = parseTextPayload(payload);
  const cached = loadPageText(document, page);
  if (cursor > cached.glyphs.length) throw new PageError('Cursor de texto no válido');
  const fragments: string[] = [];
  let bytes = 0;
  let index = cursor;
  let nextCursor: number | null = null;
  while (index < cached.glyphs.length) {
    const glyph = cached.glyphs[index];
    if (glyph === undefined) {
      index += 1;
      continue;
    }
    const serialized = JSON.stringify(glyph);
    const glyphBytes = encoder.encode(serialized).byteLength;
    const separator = fragments.length > 0 ? 1 : 0;
    if (bytes + separator + glyphBytes > MAX_PAYLOAD_BYTES) {
      if (fragments.length === 0) throw new PageError('No se pudo serializar un glifo de texto');
      nextCursor = index;
      break;
    }
    fragments.push(serialized);
    bytes += separator + glyphBytes;
    index += 1;
  }
  const body = chunkBody(page, fragments, cached.truncated, cached.completion, nextCursor);
  if (encoder.encode(body).byteLength > MAX_TEXT_CHUNK_BYTES) {
    throw new PageError('Bloque de texto demasiado grande');
  }
  return { body };
}

export const operations: readonly WorkerOperation[] = [
  { name: 'text', run: (document, payload) => runText(document, payload) },
];
