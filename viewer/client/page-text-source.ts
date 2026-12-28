import type { PageGlyphInput } from './text-layout.ts';

export type ViewerRequest = (path: string, signal?: AbortSignal) => Promise<Response>;

export type PageTextCompletion = 'complete' | 'partial';

export type PageText = {
  readonly page: number;
  readonly glyphs: readonly PageGlyphInput[];
  readonly truncated: boolean;
  readonly completion: PageTextCompletion;
};

export class PageTextError extends Error {
  override readonly name = 'PageTextError';

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const DEFAULT_MAX_PAGES = 128;
const DEFAULT_MAX_GLYPHS = 100_000;
const DEFAULT_MAX_PAGE_GLYPHS = 100_000;
const DEFAULT_MAX_PAGE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_CHUNKS = 2048;
const MAX_CHUNK_BYTES = 256 * 1024;
const MAX_CURSOR = 100_000;
const MAX_ERROR_BYTES = 8 * 1024;
const encoder = new TextEncoder();

export type PageTextStoreOptions = {
  readonly maxPages?: number;
  readonly maxGlyphs?: number;
  readonly maxPageGlyphs?: number;
  readonly maxPageBytes?: number;
  readonly maxChunks?: number;
};

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function abortError(): Error {
  const error = new Error('Petición cancelada');
  error.name = 'AbortError';
  return error;
}

function parseError(value: unknown, status: number): PageTextError {
  if (
    typeof value === 'object' &&
    value !== null &&
    'error' in value &&
    typeof value.error === 'string' &&
    value.error.length > 0
  ) {
    return new PageTextError(value.error, status);
  }
  return new PageTextError(`No se pudo leer el texto (${status})`, status);
}

function parseGlyph(value: unknown): PageGlyphInput | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  if (
    !('text' in value) ||
    (value.text !== null && typeof value.text !== 'string') ||
    !('x' in value) ||
    typeof value.x !== 'number' ||
    !Number.isFinite(value.x) ||
    !('y' in value) ||
    typeof value.y !== 'number' ||
    !Number.isFinite(value.y) ||
    !('width' in value) ||
    typeof value.width !== 'number' ||
    !Number.isFinite(value.width)
  ) {
    return undefined;
  }
  const glyph: PageGlyphInput = {
    text: typeof value.text === 'string' ? value.text : undefined,
    x: value.x,
    y: value.y,
    width: value.width,
  };
  const height =
    'height' in value &&
    typeof value.height === 'number' &&
    Number.isFinite(value.height) &&
    value.height > 0
      ? value.height
      : undefined;
  const angle =
    'angle' in value && typeof value.angle === 'number' && Number.isFinite(value.angle)
      ? value.angle
      : undefined;
  return {
    ...glyph,
    ...(height !== undefined ? { height } : {}),
    ...(angle !== undefined ? { angle } : {}),
  };
}

type ParsedChunk = {
  readonly glyphs: readonly PageGlyphInput[];
  readonly truncated: boolean;
  readonly completion: PageTextCompletion;
  readonly nextCursor: number | null;
};

function parseChunk(value: unknown, expectedPage: number, cursor: number): ParsedChunk {
  if (typeof value !== 'object' || value === null) {
    throw new PageTextError('Respuesta de texto no válida', 500);
  }
  if (
    !('page' in value) ||
    value.page !== expectedPage ||
    !('glyphs' in value) ||
    !Array.isArray(value.glyphs)
  ) {
    throw new PageTextError('Respuesta de texto no válida', 500);
  }
  const glyphs: PageGlyphInput[] = [];
  for (const item of value.glyphs) {
    const glyph = parseGlyph(item);
    if (glyph !== undefined) glyphs.push(glyph);
  }
  const truncated = 'truncated' in value && value.truncated === true;
  const completion: PageTextCompletion =
    'completion' in value && value.completion === 'partial' ? 'partial' : 'complete';
  let nextCursor: number | null = null;
  if ('nextCursor' in value && value.nextCursor !== null && value.nextCursor !== undefined) {
    const raw = value.nextCursor;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= cursor || raw > MAX_CURSOR) {
      throw new PageTextError('Respuesta de texto no válida', 500);
    }
    nextCursor = raw;
  }
  return { glyphs, truncated, completion, nextCursor };
}

type LimitedText =
  { readonly ok: true; readonly text: string; readonly bytes: number } | { readonly ok: false };

async function readLimitedText(response: Response, limit: number): Promise<LimitedText> {
  const body = response.body;
  if (body === null) {
    const text = await response.text();
    const bytes = encoder.encode(text).byteLength;
    if (bytes > limit) return { ok: false };
    return { ok: true, text, bytes };
  }
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let total = 0;
  let text = '';
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      const value = result.value;
      if (value === undefined) continue;
      const size = value.byteLength;
      if (total + size > limit) {
        await reader.cancel();
        return { ok: false };
      }
      total += size;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, text, bytes: total };
  } finally {
    reader.releaseLock();
  }
}

export class PageTextStore {
  private readonly cache = new Map<number, PageText>();
  private readonly maxPages: number;
  private readonly maxGlyphs: number;
  private readonly maxPageGlyphs: number;
  private readonly maxPageBytes: number;
  private readonly maxChunks: number;
  private cachedGlyphCount = 0;

  constructor(
    private readonly request: ViewerRequest,
    private readonly documentId: string,
    options: PageTextStoreOptions = {},
  ) {
    this.maxPages = Math.max(0, options.maxPages ?? DEFAULT_MAX_PAGES);
    this.maxGlyphs = Math.max(0, options.maxGlyphs ?? DEFAULT_MAX_GLYPHS);
    this.maxPageGlyphs = Math.max(0, options.maxPageGlyphs ?? DEFAULT_MAX_PAGE_GLYPHS);
    this.maxPageBytes = Math.max(0, options.maxPageBytes ?? DEFAULT_MAX_PAGE_BYTES);
    this.maxChunks = Math.max(0, options.maxChunks ?? DEFAULT_MAX_CHUNKS);
  }

  get size(): number {
    return this.cache.size;
  }

  get cachedGlyphs(): number {
    return this.cachedGlyphCount;
  }

  async getPage(page: number, signal?: AbortSignal): Promise<PageText> {
    const cached = this.cache.get(page);
    if (cached !== undefined) {
      this.cache.delete(page);
      this.cache.set(page, cached);
      return cached;
    }
    const glyphs: PageGlyphInput[] = [];
    let truncated = false;
    let completion: PageTextCompletion = 'complete';
    let cursor = 0;
    let nextCursor: number | null = 0;
    let chunks = 0;
    let totalBytes = 0;
    while (nextCursor !== null) {
      if (isAborted(signal)) throw abortError();
      if (chunks >= this.maxChunks || totalBytes >= this.maxPageBytes) {
        truncated = true;
        break;
      }
      const query = cursor === 0 ? '' : `?cursor=${cursor}`;
      const response = await this.request(
        `/api/documents/${encodeURIComponent(this.documentId)}/text/${page}${query}`,
        signal,
      );
      if (!response.ok) {
        const errorRead = await readLimitedText(response, MAX_ERROR_BYTES);
        let body: unknown;
        if (errorRead.ok) {
          try {
            body = JSON.parse(errorRead.text);
          } catch {
            body = undefined;
          }
        }
        throw parseError(body, response.status);
      }
      const read = await readLimitedText(response, MAX_CHUNK_BYTES);
      if (!read.ok) throw new PageTextError('Respuesta de texto no válida', 500);
      if (isAborted(signal)) throw abortError();
      if (totalBytes + read.bytes > this.maxPageBytes) {
        truncated = true;
        break;
      }
      let body: unknown;
      try {
        body = JSON.parse(read.text);
      } catch {
        throw new PageTextError('Respuesta de texto no válida', 500);
      }
      const chunk = parseChunk(body, page, cursor);
      totalBytes += read.bytes;
      chunks += 1;
      if (chunk.truncated) truncated = true;
      if (chunk.completion === 'partial') completion = 'partial';
      let reachedLimit = false;
      for (const glyph of chunk.glyphs) {
        if (glyphs.length >= this.maxPageGlyphs) {
          truncated = true;
          reachedLimit = true;
          break;
        }
        glyphs.push(glyph);
      }
      if (reachedLimit) break;
      nextCursor = chunk.nextCursor;
      cursor = nextCursor ?? cursor;
      if (nextCursor !== null && glyphs.length >= this.maxPageGlyphs) {
        truncated = true;
        break;
      }
    }
    const parsed: PageText = { page, glyphs, truncated, completion };
    this.cachePage(page, parsed);
    return parsed;
  }

  clear(): void {
    this.cache.clear();
    this.cachedGlyphCount = 0;
  }

  private cachePage(page: number, parsed: PageText): void {
    const count = parsed.glyphs.length;
    if (count > this.maxGlyphs || this.maxPages === 0) return;
    if (this.cache.has(page)) {
      const existing = this.cache.get(page);
      if (existing !== undefined) this.cachedGlyphCount -= existing.glyphs.length;
      this.cache.delete(page);
    }
    this.cache.set(page, parsed);
    this.cachedGlyphCount += count;
    while (this.cache.size > this.maxPages || this.cachedGlyphCount > this.maxGlyphs) {
      const oldest = this.cache.keys().next();
      if (oldest.done === true) break;
      const entry = this.cache.get(oldest.value);
      if (entry !== undefined) this.cachedGlyphCount -= entry.glyphs.length;
      this.cache.delete(oldest.value);
    }
  }
}
