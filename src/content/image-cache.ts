import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import type { DrawImage, ImagePlane } from './draw-target.ts';
import {
  createImageXObjectSource,
  findImageXObjectStream,
  readImageHeader,
} from './image-xobject.ts';

export const MAX_CACHED_IMAGE_PIXELS = 1_000_000;
export const MAX_CACHED_IMAGE_BYTES = 16 * 1024 * 1024;
export const MAX_PAGE_IMAGE_WORK = 1 << 26;

export type PageImageState = {
  readonly entries: Map<PdfDictionary | undefined, Map<PdfStream, DrawImage>>;
  cachedBytes: number;
  work: number;
};

export function createPageImageState(): PageImageState {
  return { entries: new Map(), cachedBytes: 0, work: 0 };
}

export function loadPageImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
  state: PageImageState,
): DrawImage {
  const stream = findImageXObjectStream(document, resources, name);
  const resourceKey = resources;
  let byStream = state.entries.get(resourceKey);
  const cached = byStream?.get(stream);
  if (cached !== undefined) return cached;
  const source = buildImage(document, resources, stream, name, state);
  if (source.kind === 'large') return source.image;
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
): DrawImage {
  return buildImage(document, resources, stream, 'en línea', state).image;
}

type BuiltImage =
  | { readonly kind: 'cacheable'; readonly image: DrawImage; readonly bytes: number }
  | { readonly kind: 'large'; readonly image: DrawImage };

function buildImage(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  stream: PdfStream,
  name: string,
  state: PageImageState,
): BuiltImage {
  try {
    const header = readImageHeader(document, stream, name);
    const work = header.width * header.height;
    if (state.work + work > MAX_PAGE_IMAGE_WORK) {
      throw new PdfError('Se agotó el presupuesto de trabajo de imágenes de la página');
    }
    state.work += work;
    const source = createImageXObjectSource(document, stream, resources, name);
    const channels = channelCount(source);
    const { coverage } = source;
    const coveragePixels = coverage === undefined ? 0 : coverage.width * coverage.height;
    if (state.work + coveragePixels > MAX_PAGE_IMAGE_WORK) {
      throw new PdfError('Se agotó el presupuesto de trabajo de imágenes de la página');
    }
    state.work += coveragePixels;
    const pixels = source.width * source.height + coveragePixels;
    const bytes = source.width * source.height * channels + coveragePixels;
    if (
      pixels <= MAX_CACHED_IMAGE_PIXELS &&
      bytes <= MAX_CACHED_IMAGE_BYTES &&
      state.cachedBytes + bytes <= MAX_CACHED_IMAGE_BYTES
    ) {
      return { kind: 'cacheable', image: materializeImage(source), bytes };
    }
    return { kind: 'large', image: source };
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
    problem: source.problem,
    rows: materializeRows(source, source.width * channelCount(source)),
    coverage:
      coverage === undefined
        ? undefined
        : {
            width: coverage.width,
            height: coverage.height,
            rows: materializeRows(coverage, coverage.width),
          },
  };
}

function materializeRows(source: ImagePlane, rowBytes: number): () => Iterator<Uint8Array> {
  const data = new Uint8Array(rowBytes * source.height);
  const iterator = source.rows();
  for (let y = 0; y < source.height; y++) {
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
        if (row >= source.height) return { done: true, value: undefined };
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
