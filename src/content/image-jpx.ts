import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { ImageError } from '../images/image-error.ts';
import type { ImageExtent } from '../images/image-extent.ts';
import { decodeJpx, type JpxImage, type JpxOptions } from '../images/jpx.ts';
import type { JpxColorSpace } from '../images/jpx-boxes.ts';
import type { JpxBudget } from '../images/jpx-budget.ts';
import { type ColorSpace, DEVICE_CMYK, DEVICE_GRAY, DEVICE_RGB } from './color-space.ts';
import { deviceCmyk } from './color-space-parse.ts';
import { labSpace } from './cie-space-parse.ts';
import type { ImagePlane } from './draw-target.ts';
import type { ComponentRows, SampleRows } from './image-component-rows.ts';
import { type ImageMaskSet, readMatte } from './image-mask.ts';

const BYTE_MAX = 255;
const HIGH_BIT_SHIFT = 7;
const LIGHTNESS_ENTRIES = 2;

const SPACES: Readonly<Record<Exclude<JpxColorSpace, 'cielab'>, ColorSpace>> = {
  gray: DEVICE_GRAY,
  rgb: DEVICE_RGB,
  sycc: DEVICE_RGB,
  cmyk: DEVICE_CMYK,
};

export function isJpxStream(document: CosDocument, dictionary: PdfDictionary): boolean {
  let filter = document.resolve(dictionary.entries.get('Filter') ?? null);
  if (filter !== null && typeof filter === 'object' && filter.kind === 'array') {
    filter = document.resolve(filter.items.at(-1) ?? null);
  }
  if (filter === null || typeof filter !== 'object' || filter.kind !== 'name') return false;
  return filter.value === 'JPXDecode';
}

function readJpx(document: CosDocument, stream: PdfStream, options: JpxOptions): JpxImage {
  const image = document.readImageStream(stream);
  if (image.kind !== 'jpx') throw new PdfError('Se esperaba una imagen JPXDecode');
  const chargeWork = (units: number) => document.chargeWork(units);
  return decodeJpx(image.data, chargeWork, options);
}

function jpxColorSpace(image: JpxImage): ColorSpace {
  const count = image.colors.length;
  const { cielab, colorSpace } = image;
  if (cielab !== undefined) return labSpace(cielab.white, cielab.decode.slice(LIGHTNESS_ENTRIES));
  const named =
    colorSpace === undefined || colorSpace === 'cielab' ? undefined : SPACES[colorSpace];
  if (named !== undefined) {
    const spare = image.declaredColors ? 0 : 1;
    if (count === named.components || count === named.components + spare) return named;
  }
  if (count >= 4) return DEVICE_CMYK;
  return count === 3 ? DEVICE_RGB : DEVICE_GRAY;
}

export function jpxColorChannels(image: JpxImage, components: number): readonly number[] {
  if (image.colors.length < components) {
    throw new ImageError(
      `El JPEG 2000 tiene ${image.colors.length} canales de color y se esperaban ${components}`,
    );
  }
  return image.colors.slice(0, components);
}

export function jpxByteRows(
  image: JpxImage,
  channels: readonly number[],
  decode: readonly number[],
): Iterator<Uint8Array> {
  const maximum = 2 ** image.depth(channels) - 1;
  const stride = channels.length;
  const tables = channels.map((_, component) => {
    const low = decode[component * 2] ?? 0;
    const high = decode[component * 2 + 1] ?? 1;
    return Uint8Array.from({ length: maximum + 1 }, (_value, sample) => {
      const value = low + (sample / maximum) * (high - low);
      return value > 0 ? Math.round(Math.min(1, value) * BYTE_MAX) : 0;
    });
  });
  const rows = image.rows(channels);
  const unchanged =
    maximum === BYTE_MAX &&
    tables.every((table) => table.every((value, sample) => value === sample));
  let buffer = new Uint8Array(0);
  return {
    next(): IteratorResult<Uint8Array> {
      const next = rows.next();
      if (next.done) return { done: true, value: undefined };
      const input = next.value;
      if (unchanged && input instanceof Uint8Array) return { done: false, value: input };
      if (buffer.length !== input.length) buffer = new Uint8Array(input.length);
      const output = buffer;
      for (let component = 0; component < stride; component++) {
        const table = tables[component];
        for (let at = component; at < input.length; at += stride) {
          output[at] = table?.[input[at] ?? 0] ?? 0;
        }
      }
      return { done: false, value: output };
    },
  };
}

export type JpxSource = {
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly extent: ImageExtent | undefined;
  readonly space: ColorSpace;
  readonly bitsPerComponent: number;
  readonly decode: readonly number[] | undefined;
  readonly samples: SampleRows;
  components(decode: readonly number[]): ComponentRows;
  opacity(matteComponents: number): ImageMaskSet | undefined;
};

export function readJpxSource(
  document: CosDocument,
  stream: PdfStream,
  declared: ColorSpace | undefined,
  budget: JpxBudget,
  reducible: boolean,
): JpxSource {
  const image = readJpx(document, stream, {
    applyPalette: declared?.kind !== 'indexed',
    convertYcc: declared === undefined,
    budget,
    reducible,
  });
  const own = declared ?? jpxColorSpace(image);
  const space = own === DEVICE_CMYK ? deviceCmyk(document) : own;
  const channels = jpxColorChannels(image, space.components);
  const depth = image.depth(channels);
  const { width, height, extent, problem } = image;
  return {
    width,
    height,
    extent,
    sourceWidth: image.sourceWidth,
    sourceHeight: image.sourceHeight,
    space,
    bitsPerComponent: depth,
    decode: declared === undefined ? image.cielab?.decode : undefined,
    samples: {
      width,
      height,
      extent,
      maxSample: 2 ** depth - 1,
      validRows: height,
      problem,
      rows: () => image.rows(channels),
    },
    components: (decode) => ({
      width,
      height,
      extent,
      validRows: height,
      problem,
      rows: () => jpxByteRows(image, channels, decode),
    }),
    opacity: (matteComponents) => readOpacity(document, stream.dictionary, image, matteComponents),
  };
}

function readOpacity(
  document: CosDocument,
  dictionary: PdfDictionary,
  image: JpxImage,
  matteComponents: number,
): ImageMaskSet | undefined {
  const mode = document.resolve(dictionary.entries.get('SMaskInData') ?? null);
  if (mode !== 1 && mode !== 2) return undefined;
  const spare = image.colors.length > matteComponents ? image.colors[matteComponents] : undefined;
  const channel = image.opacity?.channel ?? spare;
  if (channel === undefined) return undefined;
  const { width, height, extent, sourceWidth, sourceHeight } = image;
  return {
    width,
    height,
    extent,
    declared: { width: sourceWidth, height: sourceHeight },
    rows: () => jpxByteRows(image, [channel], [0, 1]),
    matte:
      mode === 2
        ? (readMatte(document, dictionary, matteComponents) ??
          new Array<number>(matteComponents).fill(0))
        : undefined,
  };
}

export function readJpxStencil(
  document: CosDocument,
  stream: PdfStream,
  paintedBit: 0 | 1,
  budget: JpxBudget,
): ImagePlane {
  const image = readJpx(document, stream, { budget });
  const channels = jpxColorChannels(image, 1);
  const { width, height, problem } = image;
  return {
    width,
    height,
    problem,
    rows() {
      const rows = jpxByteRows(image, channels, [0, 1]);
      return {
        next(): IteratorResult<Uint8Array> {
          const next = rows.next();
          if (next.done) return { done: true, value: undefined };
          const row = next.value;
          for (let x = 0; x < row.length; x++) {
            row[x] = (row[x] ?? 0) >> HIGH_BIT_SHIFT === paintedBit ? BYTE_MAX : 0;
          }
          return { done: false, value: row };
        },
      };
    },
  };
}
