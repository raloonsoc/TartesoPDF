import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfString, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import type { ScaleRequest } from '../images/image-scale.ts';
import type { DrawImage, ImagePlane } from './draw-target.ts';
import {
  createImageXObjectSource,
  findImageXObjectStream,
  readImageHeader,
} from './image-xobject.ts';

const MAX_FIRST_USE_CACHE_PIXELS = 1_000_000;
const MAX_CACHED_IMAGE_BYTES = 128 * 1024 * 1024;
const DECODE_PIXEL_WORK = 4;

export type PageImageState = {
  readonly entries: Map<PdfDictionary | undefined, Map<PdfStream, DrawImage>>;
  cachedBytes: number;
  readonly decoded: Set<PdfStream>;
  lastLarge: LargeImage | undefined;
  readonly inline: Map<PdfString, DrawImage>;
};

type LargeImage = {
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
  target?: ScaleRequest,
): DrawImage {
  const stream = findImageXObjectStream(document, resources, name);
  const resourceKey = resources;
  let byStream = state.entries.get(resourceKey);
  const cached = byStream?.get(stream);
  if (cached !== undefined) {
    if (isSharpEnough(cached, target)) return cached;
    byStream?.delete(stream);
    state.cachedBytes -= byteSize(cached);
  }
  const { lastLarge } = state;
  if (
    lastLarge?.stream === stream &&
    lastLarge.resources === resources &&
    isSharpEnough(lastLarge.image, target)
  ) {
    return lastLarge.image;
  }
  state.lastLarge = undefined;
  const source = buildImage(document, resources, stream, name, state.cachedBytes, target, state);
  if (source.kind === 'large') {
    if (state.cachedBytes + source.bytes > MAX_CACHED_IMAGE_BYTES) {
      state.lastLarge = { resources, stream, image: source.image };
    }
    return source.image;
  }
  state.cachedBytes += source.bytes;
  if (byStream === undefined) {
    byStream = new Map();
    state.entries.set(resourceKey, byStream);
  }
  byStream.set(stream, source.image);
  return source.image;
}

export function loadInlineImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  stream: PdfStream,
  state: PageImageState,
  target?: ScaleRequest,
): DrawImage {
  return buildImage(document, resources, stream, 'en línea', state.cachedBytes, target).image;
}

export function loadReplayedInlineImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  data: PdfString,
  dictionary: PdfDictionary,
  state: PageImageState,
  target?: ScaleRequest,
): DrawImage {
  const cached = state.inline.get(data);
  if (cached !== undefined) {
    if (isSharpEnough(cached, target)) return cached;
    state.inline.delete(data);
    state.cachedBytes -= byteSize(cached);
  }
  const stream = document.createInlineStream(dictionary, data.bytes);
  const built = buildImage(document, resources, stream, 'en línea', state.cachedBytes, target);
  if (built.kind === 'cacheable') {
    state.cachedBytes += built.bytes;
    state.inline.set(data, built.image);
  }
  return built.image;
}

function isSharpEnough(image: DrawImage, target: ScaleRequest | undefined): boolean {
  const { reducedTo } = image;
  if (reducedTo === undefined) return true;
  if (target === undefined) return false;
  return target.width <= reducedTo.width && target.height <= reducedTo.height;
}

function byteSize(image: DrawImage): number {
  const { coverage } = image;
  const coverageBytes = coverage === undefined ? 0 : coverage.width * coverage.height;
  return image.width * image.height * channelCount(image) + coverageBytes;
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
  target: ScaleRequest | undefined,
  state?: PageImageState,
): BuiltImage {
  try {
    const header = readImageHeader(document, stream, name);
    document.chargeWork(header.width * header.height * DECODE_PIXEL_WORK);
    const source = createImageXObjectSource(document, stream, resources, name, undefined, target);
    const { coverage } = source;
    const coveragePixels = coverage === undefined ? 0 : coverage.width * coverage.height;
    document.chargeWork(coveragePixels * DECODE_PIXEL_WORK);
    const pixels = source.width * source.height + coveragePixels;
    const bytes = byteSize(source);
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
  const { coverage } = source;
  return {
    width: source.width,
    height: source.height,
    format: source.format,
    shownRows: source.shownRows,
    reducedTo: source.reducedTo,
    problem: source.problem,
    rows: materializeRows(source, source.width * channelCount(source)),
    coverage:
      coverage === undefined
        ? undefined
        : {
            width: coverage.width,
            height: coverage.height,
            problem: coverage.problem,
            rows: materializeRows(coverage, coverage.width),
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
