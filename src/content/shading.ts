import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { type ColorSpace, colorFromComponents } from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { Color } from './draw-target.ts';
import type { FormBBox } from './form-geometry.ts';
import type { Matrix } from './matrix.ts';
import type { MeshGeometry } from './mesh-data.ts';
import { resolveMeshShading } from './mesh-shading.ts';
import { resolveParametricShading } from './parametric-shading.ts';
import type { CompiledFunction } from './pdf-function.ts';
import { readFixedNumbers, requireShadingNumber } from './shading-entries.ts';

export type ShadingHeader = {
  readonly colorSpace: ColorSpace;
  readonly rgb: Float64Array;
  readonly background: Color | undefined;
  readonly bbox: FormBBox | undefined;
};

export type ShadingRamp =
  | { readonly kind: 'unmeasured' | 'exact' }
  | { readonly kind: 'table'; readonly colors: Int32Array };

export type ParametricShading = ShadingHeader & {
  readonly kind: 'function' | 'axial' | 'radial';
  readonly function: CompiledFunction;
  readonly matrix: Matrix;
  readonly inverseMatrix: Matrix | undefined;
  readonly domain: Float64Array;
  readonly coords: Float64Array;
  readonly extend: readonly [boolean, boolean];
  readonly inputs: Float64Array;
  readonly outputs: Float64Array;
  ramp: ShadingRamp;
};

export type MeshShading = ShadingHeader & {
  readonly kind: 'mesh';
  readonly geometry: MeshGeometry;
  readonly problem: string | undefined;
  readonly tint: TintFunction | undefined;
};

export type TintFunction = {
  readonly function: CompiledFunction;
  readonly low: number;
  readonly high: number;
  table: Float32Array | undefined;
};

export type Shading = ParametricShading | MeshShading;

export function resolveNamedShading(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
): Shading {
  if (resources === undefined) {
    throw new PdfError(`La página no tiene recursos para el sombreado /${name}`);
  }
  const shadingEntry = resources.entries.get('Shading');
  if (shadingEntry === undefined) {
    throw new PdfError(`No hay /Shading en los recursos para /${name}`);
  }
  const shadings = asDictionary(document.resolve(shadingEntry));
  if (shadings === undefined) {
    throw new PdfError('Se esperaba un diccionario en /Shading de los recursos');
  }
  const entry = shadings.entries.get(name);
  if (entry === undefined) {
    throw new PdfError(`No existe el sombreado /${name} en los recursos`);
  }
  return resolveShading(document, resources, entry);
}

export function resolveShading(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  object: PdfObject,
): Shading {
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') {
    throw new PdfError('El sombreado no es un diccionario');
  }
  let dictionary: PdfDictionary;
  if (value.kind === 'dictionary') dictionary = value;
  else if (value.kind === 'stream') dictionary = value.dictionary;
  else throw new PdfError('El sombreado no es un diccionario');

  const shadingType = requireShadingNumber(document, dictionary, 'ShadingType');
  if (!Number.isInteger(shadingType)) {
    throw new PdfError('El /ShadingType del sombreado no es entero');
  }
  if (shadingType === 1 || shadingType === 2 || shadingType === 3) {
    const header = readHeader(document, resources, dictionary);
    return resolveParametricShading(document, dictionary, shadingType, header);
  }
  if (shadingType === 4 || shadingType === 5 || shadingType === 6 || shadingType === 7) {
    if (value.kind !== 'stream') throw new PdfError('El sombreado de malla no es un stream');
    const header = readHeader(document, resources, dictionary);
    return resolveMeshShading(document, value, shadingType, header);
  }
  throw new PdfError(`Sombreado de tipo ${shadingType} no admitido`);
}

function readHeader(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  dictionary: PdfDictionary,
): ShadingHeader {
  const colorSpaceEntry = dictionary.entries.get('ColorSpace');
  if (colorSpaceEntry === undefined) throw new PdfError('El sombreado no tiene /ColorSpace');
  const colorSpaceResolution = resolveColorSpace(document, resources, colorSpaceEntry);
  if (colorSpaceResolution.kind !== 'supported') {
    const reason =
      colorSpaceResolution.kind === 'unsupported'
        ? colorSpaceResolution.problem
        : 'no se admite un espacio /Pattern en un sombreado';
    throw new PdfError(`Espacio de color del sombreado no admitido: ${reason}`);
  }
  const colorSpace = colorSpaceResolution.space;
  const background = readBackground(document, dictionary, colorSpace, colorSpace.components);
  const bbox = readBBox(document, dictionary);
  return { colorSpace, rgb: new Float64Array(3), background, bbox };
}

function readBackground(
  document: CosDocument,
  dictionary: PdfDictionary,
  colorSpace: ColorSpace,
  componentCount: number,
): Color | undefined {
  const entry = dictionary.entries.get('Background');
  if (entry === undefined) return undefined;
  const numbers = readFixedNumbers(document, entry, componentCount, '/Background del sombreado');
  return colorFromComponents(colorSpace, Float64Array.from(numbers));
}

function readBBox(document: CosDocument, dictionary: PdfDictionary): FormBBox | undefined {
  const entry = dictionary.entries.get('BBox');
  if (entry === undefined) return undefined;
  const numbers = readFixedNumbers(document, entry, 4, '/BBox del sombreado');
  const [x1, y1, x2, y2] = numbers;
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined)
    return undefined;
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const bottom = Math.min(y1, y2);
  const top = Math.max(y1, y2);
  if (!(right > left) || !(top > bottom)) {
    throw new PdfError('/BBox del sombreado no tiene área');
  }
  return { left, bottom, right, top };
}
