import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfString, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import type { DrawImage, ImagePlane } from './draw-target.ts';
import {
  createImageXObjectSource,
  findImageXObjectStream,
  readImageHeader,
} from './image-xobject.ts';
import { pageScope } from './page-scope.ts';

const MAX_FIRST_USE_CACHE_PIXELS = 1_000_000;
const MAX_CACHED_IMAGE_BYTES = 128 * 1024 * 1024;
const DECODE_PIXEL_WORK = 4;

export type PageImageState = {
  readonly entries: Map<object, Map<PdfDictionary | undefined, Map<PdfStream, DrawImage>>>;
  cachedBytes: number;
  readonly decoded: Set<PdfStream>;
  lastLarge: LargeImage | undefined;
  readonly inline: Map<object, Map<PdfDictionary | undefined, Map<PdfString, DrawImage>>>;
};

type LargeImage = {
  readonly scope: object;
  readonly resources: PdfDictionary | undefined;
  readonly stream: PdfStream;
  readonly image: DrawImage;
};

export function createPageImageState(): PageImageState {
  return {
    entries: new Map(),
    cachedBytes: 0,
    decoded: new Set(),
    lastLarge: undefined,
    inline: new Map(),
  };
}

export function loadPageImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
  state: PageImageState,
): DrawImage {
  const stream = findImageXObjectStream(document, resources, name);
  const scope = pageScope(document);
  const entries = scoped(state.entries, scope);
  let byStream = entries.get(resources);
  const cached = byStream?.get(stream);
  if (cached !== undefined) return cached;
  const { lastLarge } = state;
  const repeated =
    lastLarge?.scope === scope && lastLarge.stream === stream && lastLarge.resources === resources;
  if (repeated) return lastLarge.image;
  state.lastLarge = undefined;
  const source = buildImage(document, resources, stream, name, state.cachedBytes, state);
  if (source.kind === 'large') {
    if (state.cachedBytes + source.bytes > MAX_CACHED_IMAGE_BYTES) {
      state.lastLarge = { scope, resources, stream, image: source.image };
    }
    return source.image;
  }
  state.cachedBytes += source.bytes;
  if (byStream === undefined) {
    byStream = new Map();
    entries.set(resources, byStream);
  }
  byStream.set(stream, source.image);
  return source.image;
}

export function loadInlineImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  stream: PdfStream,
  state: PageImageState,
): DrawImage {
  return buildImage(document, resources, stream, 'en línea', state.cachedBytes).image;
}

export function loadReplayedInlineImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  data: PdfString,
  dictionary: PdfDictionary,
  state: PageImageState,
): DrawImage {
  const inline = scoped(state.inline, pageScope(document));
  let byData = inline.get(resources);
  const cached = byData?.get(data);
  if (cached !== undefined) return cached;
  const stream = document.createInlineStream(dictionary, data.bytes);
  const built = buildImage(document, resources, stream, 'en línea', state.cachedBytes);
  if (built.kind === 'cacheable') {
    state.cachedBytes += built.bytes;
    if (byData === undefined) {
      byData = new Map();
      inline.set(resources, byData);
    }
    byData.set(data, built.image);
  }
  return built.image;
}

function scoped<Value>(byScope: Map<object, Map<PdfDictionary | undefined, Value>>, scope: object) {
  let byResources = byScope.get(scope);
  if (byResources === undefined) {
    byResources = new Map();
    byScope.set(scope, byResources);
  }
  return byResources;
}

type BuiltImage =
  | { readonly kind: 'cacheable'; readonly image: DrawImage; readonly bytes: number }
  | { readonly kind: 'large'; readonly image: DrawImage; readonly bytes: number };

function buildImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  stream: PdfStream,
  name: string,
  cachedBytes: number,
  state?: PageImageState,
): BuiltImage {
  try {
    const header = readImageHeader(document, stream, name);
    document.chargeWork(header.width * header.height * DECODE_PIXEL_WORK);
    const inline = state === undefined;
    const source = createImageXObjectSource(document, stream, resources, name, undefined, !inline);
    const channels = channelCount(source);
    const { coverage } = source;
    const coveragePixels = coverage === undefined ? 0 : coverage.width * coverage.height;
    document.chargeWork(coveragePixels * DECODE_PIXEL_WORK);
    const pixels = source.width * source.height + coveragePixels;
    const bytes = source.width * source.height * channels + coveragePixels;
    const reusable = state?.decoded.has(stream) === true;
    state?.decoded.add(stream);
    if (
      (pixels <= MAX_FIRST_USE_CACHE_PIXELS || reusable) &&
      bytes <= MAX_CACHED_IMAGE_BYTES &&
      cachedBytes + bytes <= MAX_CACHED_IMAGE_BYTES
    ) {
      return { kind: 'cacheable', image: materializeImage(source), bytes };
    }
    return { kind: 'large', image: source, bytes };
  } catch (error) {
    if (error instanceof ImageError) {
      throw new PdfError(`Imagen /${name} inválida: ${error.message}`, undefined, {
        cause: error,
      });
    }
    throw error;
  }
}

function materializeImage(source: DrawImage): DrawImage {
  const { averaged, coverage } = source;
  if (averaged !== undefined) return materializeOnUse(source, averaged);
  return {
    width: source.width,
    height: source.height,
    format: source.format,
    shownRows: source.shownRows,
    extent: source.extent,
    problem: source.problem,
    rows: materializeRows(source, source.width * channelCount(source)),
    coverage:
      coverage === undefined
        ? undefined
        : {
            width: coverage.width,
            height: coverage.height,
            extent: coverage.extent,
            problem: coverage.problem,
            rows: materializeRows(coverage, coverage.width),
          },
  };
}

function materializeOnUse(
  source: DrawImage,
  averaged: NonNullable<DrawImage['averaged']>,
): DrawImage {
  const reductions = new Map<number, DrawImage | undefined>();
  let whole: (() => Iterator<Uint8Array>) | undefined;
  return {
    ...source,
    rows: () => {
      whole ??= materializeRows(source, source.width * channelCount(source));
      return whole();
    },
    averaged: (halvings) => {
      if (reductions.has(halvings)) return reductions.get(halvings);
      const reduced = averaged(halvings);
      const kept = reduced === undefined ? undefined : materializeImage(reduced);
      reductions.set(halvings, kept);
      return kept;
    },
  };
}

function materializeRows(source: ImagePlane, rowBytes: number): () => Iterator<Uint8Array> {
  const { height } = source;
  const data = new Uint8Array(rowBytes * height);
  const iterator = source.rows();
  for (let y = 0; y < height; y++) {
    const next = iterator.next();
    if (next.done) throw new ImageError('La imagen termina antes de entregar todas sus filas');
    if (next.value.length < rowBytes) {
      throw new ImageError('Una fila de imagen tiene menos píxeles de los declarados');
    }
    data.set(next.value.subarray(0, rowBytes), y * rowBytes);
  }
  return () => {
    let row = 0;
    return {
      next(): IteratorResult<Uint8Array> {
        if (row >= height) return { done: true, value: undefined };
        const value = data.subarray(row * rowBytes, (row + 1) * rowBytes);
        row += 1;
        return { done: false, value };
      },
    };
  };
}

function channelCount(image: DrawImage): number {
  if (image.format === 'stencil') return 1;
  return image.format === 'rgba-premultiplied' ? 4 : 3;
}
