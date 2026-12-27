import { CURVE_SAMPLES, readFixed, readSignature, writeCurveSamples } from './icc-curve.ts';
import { IccError } from './icc-error.ts';

export type IccProfile =
  | { readonly kind: 'gray'; readonly curves: Float32Array }
  | { readonly kind: 'matrix'; readonly curves: Float32Array; readonly primaries: Float64Array }
  | { readonly kind: 'unused' };

type Tags = ReadonlyMap<string, DataView>;

const HEADER_BYTES = 128;
const TAG_ENTRY_BYTES = 12;
const MAX_TAGS = 256;
const XYZ_TAG_BYTES = 20;
const MAX_PRIMARY = 4;
const MIN_DETERMINANT = 1e-4;
const SUPPORTED_VERSIONS: readonly number[] = [2, 4];
const PRIMARY_TAGS: readonly string[] = ['rXYZ', 'gXYZ', 'bXYZ'];
const CURVE_TAGS: readonly string[] = ['rTRC', 'gTRC', 'bTRC'];
const SPACE_CHANNELS: ReadonlyMap<string, number> = new Map([
  ['GRAY', 1],
  ['RGB ', 3],
  ['Lab ', 3],
  ['XYZ ', 3],
  ['CMYK', 4],
]);

export function parseIccProfile(bytes: Uint8Array, components: number): IccProfile {
  const view = readHeader(bytes);
  const space = readSignature(view, 16);
  const channels = SPACE_CHANNELS.get(space);
  if (channels !== undefined && channels !== components) {
    throw new IccError(`El perfil tiene ${channels} canales y /N declara ${components}`);
  }
  const tags = readTags(view);
  if (space !== 'RGB ' && space !== 'GRAY') return { kind: 'unused' };
  if (readSignature(view, 20) !== 'XYZ ') return { kind: 'unused' };
  const needed = space === 'GRAY' ? ['kTRC'] : [...PRIMARY_TAGS, ...CURVE_TAGS];
  if (!needed.every((name) => tags.has(name))) {
    if (tags.has('A2B0')) return { kind: 'unused' };
    throw new IccError('El perfil no trae ni matriz con curvas ni tabla');
  }
  if (space === 'GRAY') return { kind: 'gray', curves: readCurves(tags, ['kTRC']) };
  return { kind: 'matrix', curves: readCurves(tags, CURVE_TAGS), primaries: readPrimaries(tags) };
}

function readHeader(bytes: Uint8Array): DataView {
  if (bytes.length < HEADER_BYTES + 4) throw new IccError('El perfil está cortado');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readSignature(view, 36) !== 'acsp') throw new IccError('El perfil no lleva la firma acsp');
  const size = view.getUint32(0);
  if (size < HEADER_BYTES + 4 || size > bytes.length) throw new IccError('El perfil está cortado');
  const version = view.getUint8(8);
  if (!SUPPORTED_VERSIONS.includes(version)) {
    throw new IccError(`Versión de perfil no admitida: ${version}`);
  }
  return new DataView(bytes.buffer, bytes.byteOffset, size);
}

function readTags(view: DataView): Tags {
  const count = view.getUint32(HEADER_BYTES);
  const end = HEADER_BYTES + 4 + TAG_ENTRY_BYTES * count;
  if (count > MAX_TAGS || end > view.byteLength) {
    throw new IccError(`El perfil declara demasiadas etiquetas: ${count}`);
  }
  const tags = new Map<string, DataView>();
  for (let entry = HEADER_BYTES + 4; entry < end; entry += TAG_ENTRY_BYTES) {
    const offset = view.getUint32(entry + 4);
    const length = view.getUint32(entry + 8);
    if (offset < end || offset + length > view.byteLength) {
      throw new IccError('Una etiqueta del perfil cae fuera de él');
    }
    tags.set(
      readSignature(view, entry),
      new DataView(view.buffer, view.byteOffset + offset, length),
    );
  }
  return tags;
}

function readCurves(tags: Tags, names: readonly string[]): Float32Array {
  const curves = new Float32Array(names.length * CURVE_SAMPLES);
  for (const [channel, name] of names.entries()) {
    const out = curves.subarray(channel * CURVE_SAMPLES, (channel + 1) * CURVE_SAMPLES);
    writeCurveSamples(requireTag(tags, name), out);
  }
  return curves;
}

function readPrimaries(tags: Tags): Float64Array {
  const matrix = new Float64Array(9);
  for (const [column, name] of PRIMARY_TAGS.entries()) {
    const tag = requireTag(tags, name);
    if (tag.byteLength < XYZ_TAG_BYTES || readSignature(tag, 0) !== 'XYZ ') {
      throw new IccError(`La primaria ${name} no es válida`);
    }
    for (let row = 0; row < 3; row++) {
      const value = readFixed(tag, 8 + 4 * row);
      if (Math.abs(value) > MAX_PRIMARY) throw new IccError(`La primaria ${name} es imposible`);
      matrix[row * 3 + column] = value;
    }
  }
  if (Math.abs(determinant(matrix)) < MIN_DETERMINANT) {
    throw new IccError('Las primarias del perfil no forman un espacio de color');
  }
  return matrix;
}

function requireTag(tags: Tags, name: string): DataView {
  const tag = tags.get(name);
  if (tag === undefined) throw new IccError(`Falta la etiqueta ${name}`);
  return tag;
}

function determinant(matrix: Float64Array): number {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, h = 0, i = 0] = matrix;
  return a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
}
