import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { ScaleRequest } from '../images/image-scale.ts';
import { createJpxBudget } from '../images/jpx-budget.ts';
import { type ColorSpace, defaultDecode, withoutIccIdentity } from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { DrawImage } from './draw-target.ts';
import { findColorKey, readColorKey } from './image-color-key.ts';
import { isJpxStream, readJpxSource } from './image-jpx.ts';
import { createConvertedRows } from './image-color-rows.ts';
import {
  type ComponentRows,
  createComponentRows,
  createSampleRows,
  type SampleRows,
} from './image-component-rows.ts';
import { createMaskedRows, createRgbRows, type DeviceKind } from './image-device-rows.ts';
import {
  type ImageDimensions,
  readBitsPerComponent,
  readDecodeArray,
  readImageDimensions,
} from './image-fields.ts';
import { hasMatte, readImageMasks } from './image-mask.ts';
import { isStencilImage, readStencil } from './image-stencil.ts';
import { hideMissingRows } from './missing-rows.ts';

type Pixels =
  | { readonly kind: 'samples'; readonly rows: SampleRows }
  | { readonly kind: 'device'; readonly device: DeviceKind; readonly rows: ComponentRows };

export type ImageHeader = {
  readonly width: number;
  readonly height: number;
};

export function findImageXObjectStream(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
): PdfStream {
  if (resources === undefined) throw new PdfError('La página no tiene recursos para el XObject');
  const xobjectsEntry = resources.entries.get('XObject');
  if (xobjectsEntry === undefined) throw new PdfError('No hay /XObject en los recursos');
  const xobjects = asDictionary(document.resolve(xobjectsEntry));
  if (xobjects === undefined) throw new PdfError('Se esperaba un diccionario en /XObject');
  const entry = xobjects.entries.get(name);
  if (entry === undefined) throw new PdfError(`No existe el XObject /${name} en los recursos`);
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
    throw new PdfError(`El XObject /${name} no es un stream`);
  }
  return value;
}

export function readImageHeader(
  document: CosDocument,
  stream: PdfStream,
  name: string,
): ImageHeader {
  const dictionary = stream.dictionary;
  const subtypeObject = document.resolve(dictionary.entries.get('Subtype') ?? null);
  if (
    subtypeObject === null ||
    typeof subtypeObject !== 'object' ||
    subtypeObject.kind !== 'name' ||
    subtypeObject.value !== 'Image'
  ) {
    throw new PdfError(`El XObject /${name} no es una imagen`);
  }
  const dimensions = readImageDimensions(document, dictionary, `Imagen /${name}`);
  return dimensions;
}

export function createImageXObjectSource(
  document: CosDocument,
  stream: PdfStream,
  resources: PdfDictionary | undefined,
  name: string,
  budget = createJpxBudget((units) => document.chargeWork(units)),
  target?: ScaleRequest,
): DrawImage {
  const dictionary = stream.dictionary;
  const base = readImageHeader(document, stream, name);
  if (isStencilImage(document, dictionary)) {
    const stencil = readStencil(document, stream, base, `La máscara de imagen /${name}`, budget);
    const { width, height, problem } = stencil;
    return { width, height, format: 'stencil', problem, rows: () => stencil.rows() };
  }
  const isJpx = isJpxStream(document, dictionary);
  const declared = isJpx
    ? declaredSpace(document, dictionary, resources)
    : requireSpace(document, dictionary, resources);
  const colorKeyArray = findColorKey(document, dictionary);
  const matted = hasMatte(document, dictionary);
  const needsAllSamples = matted || colorKeyArray !== undefined || declared?.kind === 'indexed';
  const ownTarget = needsAllSamples ? undefined : target;
  const jpx = isJpx ? readJpxSource(document, stream, declared, budget, ownTarget) : undefined;
  const space = jpx?.space ?? declared;
  if (space === undefined) throw new PdfError('La imagen no tiene /ColorSpace');
  const components = space.components;
  const bitsPerComponent = jpx?.bitsPerComponent ?? readBitsPerComponent(document, dictionary);
  const standard = defaultDecode(space, bitsPerComponent);
  const decode =
    isJpx && declared === undefined ? standard : readDecodeArray(document, dictionary, standard);
  const layout = { ...base, components, bitsPerComponent };
  const device = colorKeyArray === undefined ? deviceKind(space) : undefined;
  const pixels: Pixels =
    device === undefined
      ? {
          kind: 'samples',
          rows: jpx?.samples ?? createSampleRows(document, stream, layout, ownTarget),
        }
      : {
          kind: 'device',
          device,
          rows:
            jpx?.components(decode) ??
            createComponentRows(document, stream, { ...layout, decode }, ownTarget),
        };
  const size = { width: pixels.rows.width, height: pixels.rows.height };
  const sourceSize =
    jpx === undefined ? base : { width: jpx.sourceWidth, height: jpx.sourceHeight };
  const reduced = size.width !== sourceSize.width || size.height !== sourceSize.height;
  const matteComponents = space.kind === 'indexed' ? space.base.components : components;
  const softMask = document.resolve(dictionary.entries.get('SMask') ?? null);
  const inBand = softMask === null ? jpx?.opacity(matteComponents) : undefined;
  const mask =
    inBand ??
    readImageMasks(document, stream, dictionary, matteComponents, resources, budget, {
      target: matted ? undefined : target,
      fullGrid: reduced ? undefined : sourceSize,
    });
  const sameGrid = mask?.width === size.width && mask.height === size.height;
  const masks = sameGrid ? mask : undefined;
  const coverage = sameGrid ? undefined : mask;
  const reducedTo = smallestOf(reduced ? size : undefined, mask?.reducedTo);
  const colorKey = inBand === undefined ? colorKeyArray : undefined;
  if (pixels.kind === 'samples') {
    const samples = pixels.rows;
    const bounds =
      colorKey === undefined
        ? undefined
        : readColorKey(document, colorKey, components, bitsPerComponent, samples.maxSample);
    const opaque = masks === undefined && bounds === undefined && space.kind !== 'none';
    return hideMissingRows(samples.validRows, {
      ...size,
      coverage,
      reducedTo,
      format: opaque ? 'rgb' : 'rgba-premultiplied',
      problem: samples.problem ?? mask?.problem,
      rows: () =>
        createConvertedRows(
          size.width,
          space,
          decode,
          samples.rows(),
          masks,
          samples.maxSample,
          bounds,
        ),
    });
  }
  const { device: kind, rows: direct } = pixels;
  if (masks === undefined) {
    return hideMissingRows(direct.validRows, {
      ...size,
      coverage,
      reducedTo,
      format: 'rgb',
      problem: direct.problem ?? mask?.problem,
      rows: () => createRgbRows(size.width, components, kind, direct.rows()),
    });
  }
  return hideMissingRows(direct.validRows, {
    ...size,
    reducedTo,
    format: 'rgba-premultiplied',
    problem: direct.problem ?? mask?.problem,
    rows: () => createMaskedRows(size.width, components, kind, direct, masks),
  });
}

function smallestOf(
  first: ImageDimensions | undefined,
  second: ImageDimensions | undefined,
): ImageDimensions | undefined {
  if (first === undefined || second === undefined) return first ?? second;
  return {
    width: Math.min(first.width, second.width),
    height: Math.min(first.height, second.height),
  };
}

function declaredSpace(
  document: CosDocument,
  dictionary: PdfDictionary,
  resources: PdfDictionary | undefined,
): ColorSpace | undefined {
  const object = dictionary.entries.get('ColorSpace');
  if (object === undefined) return undefined;
  const resolution = resolveColorSpace(document, resources, object);
  if (resolution.kind === 'unsupported') throw new PdfError(resolution.problem);
  if (resolution.kind === 'pattern') {
    throw new PdfError('El espacio /Pattern no se admite en imágenes');
  }
  return resolution.space;
}

function requireSpace(
  document: CosDocument,
  dictionary: PdfDictionary,
  resources: PdfDictionary | undefined,
): ColorSpace {
  const space = declaredSpace(document, dictionary, resources);
  if (space === undefined) throw new PdfError('La imagen no tiene /ColorSpace');
  return space;
}

function deviceKind(declared: ColorSpace): DeviceKind | undefined {
  const space = withoutIccIdentity(declared);
  if (space.kind === 'gray' || space.kind === 'rgb' || space.kind === 'cmyk') return space.kind;
  return undefined;
}
