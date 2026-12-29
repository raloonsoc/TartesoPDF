import { encodeSrgb } from './cie-color.ts';
import type { Curve } from './icc-curve.ts';

export type ProfileTransform = {
  readonly curves: readonly Curve[];
  readonly matrix: Float64Array | undefined;
};

export type ProfileRows = {
  readonly table: Uint8Array;
  find(row: Uint8Array | Uint16Array, start: number): number;
  convert(row: Uint8Array | Uint16Array, output: Uint8Array, width: number): void;
};

const ENCODE_STEPS = 4096;
const BYTE_MAX = 255;
const SAMPLE_MASK = 0xffff;
const WORK_PER_PREPARED_LEVEL = 16;

export type ProfileSamples = {
  readonly maxSample: number;
  readonly pixelCount: number;
  readonly chargeWork: (units: number) => void;
};

type Level = (channel: number, sample: number) => number;

let encodeTable: Uint8Array | undefined;

const encodedRgb = new Uint8Array(3);

export function writeProfileRgb(
  profile: ProfileTransform,
  values: Float64Array,
  rgb: Float64Array,
): void {
  const bytes = sharedEncodeTable();
  const { matrix } = profile;
  const first = linearize(profile, 0, values[0] ?? 0);
  if (matrix === undefined) {
    rgb.fill(encodeByte(bytes, first) / BYTE_MAX);
    return;
  }
  const second = linearize(profile, 1, values[1] ?? 0);
  const third = linearize(profile, 2, values[2] ?? 0);
  writeMatrixBytes(bytes, matrix, first, second, third, encodedRgb, 0);
  for (let channel = 0; channel < 3; channel++) {
    rgb[channel] = (encodedRgb[channel] ?? 0) / BYTE_MAX;
  }
}

export function createProfileRows(
  profile: ProfileTransform,
  ranges: Float64Array,
  decode: Float64Array,
  { maxSample, pixelCount, chargeWork }: ProfileSamples,
): ProfileRows {
  const levels = maxSample + 1;
  const level: Level = (channel, sample) => {
    const low = decode[2 * channel] ?? 0;
    const high = decode[2 * channel + 1] ?? 1;
    const value = low + (sample / maxSample) * (high - low);
    const bottom = ranges[2 * channel] ?? 0;
    const top = ranges[2 * channel + 1] ?? 1;
    return linearize(profile, channel, Math.min(top, Math.max(bottom, value)));
  };
  const prepare = pixelCount >= levels;
  if (prepare) chargeWork(levels * profile.curves.length * WORK_PER_PREPARED_LEVEL);
  const { matrix } = profile;
  if (matrix === undefined) return grayRows(level, levels, prepare);
  return colorRows(matrix, level, levels, prepare);
}

function grayRows(level: Level, levels: number, prepare: boolean): ProfileRows {
  const bytes = sharedEncodeTable();
  const encode = (sample: number): number => encodeByte(bytes, level(0, sample));
  let gray = encode;
  if (prepare) {
    const grays = Uint8Array.from({ length: levels }, (_, sample) => encode(sample));
    gray = (sample) => grays[sample] ?? 0;
  }
  const table = new Uint8Array(3);
  return {
    table,
    find(row, start) {
      table.fill(gray(row[start] ?? 0));
      return 0;
    },
    convert(row, output, width) {
      for (let x = 0; x < width; x++) {
        const value = gray(row[x] ?? 0);
        output[3 * x] = value;
        output[3 * x + 1] = value;
        output[3 * x + 2] = value;
      }
    },
  };
}

function colorRows(
  matrix: Float64Array,
  level: Level,
  levels: number,
  prepare: boolean,
): ProfileRows {
  const bytes = sharedEncodeTable();
  const table = new Uint8Array(3);
  const parts = prepare ? matrixParts(matrix, level, levels) : undefined;
  const convertAt = (
    row: Uint8Array | Uint16Array,
    start: number,
    output: Uint8Array,
    offset: number,
  ): void => {
    if (parts === undefined) {
      const first = level(0, row[start] ?? 0);
      const second = level(1, row[start + 1] ?? 0);
      const third = level(2, row[start + 2] ?? 0);
      writeMatrixBytes(bytes, matrix, first, second, third, output, offset);
      return;
    }
    const first = ((row[start] ?? 0) & SAMPLE_MASK) * 3;
    const second = (levels + ((row[start + 1] ?? 0) & SAMPLE_MASK)) * 3;
    const third = (2 * levels + ((row[start + 2] ?? 0) & SAMPLE_MASK)) * 3;
    for (let channel = 0; channel < 3; channel++) {
      output[offset + channel] = encodeByte(
        bytes,
        (parts[first + channel] ?? 0) +
          (parts[second + channel] ?? 0) +
          (parts[third + channel] ?? 0),
      );
    }
  };
  return {
    table,
    find(row, start) {
      convertAt(row, start, table, 0);
      return 0;
    },
    convert(row, output, width) {
      for (let x = 0; x < width; x++) convertAt(row, 3 * x, output, 3 * x);
    },
  };
}

function matrixParts(matrix: Float64Array, level: Level, levels: number): Float64Array {
  const parts = new Float64Array(levels * 9);
  for (let channel = 0; channel < 3; channel++) {
    for (let sample = 0; sample < levels; sample++) {
      const linear = level(channel, sample);
      const at = (channel * levels + sample) * 3;
      for (let output = 0; output < 3; output++) {
        parts[at + output] = (matrix[output * 3 + channel] ?? 0) * linear;
      }
    }
  }
  return parts;
}

function writeMatrixBytes(
  bytes: Uint8Array,
  matrix: Float64Array,
  first: number,
  second: number,
  third: number,
  output: Uint8Array,
  offset: number,
): void {
  for (let row = 0; row < 3; row++) {
    output[offset + row] = encodeByte(
      bytes,
      (matrix[row * 3] ?? 0) * first +
        (matrix[row * 3 + 1] ?? 0) * second +
        (matrix[row * 3 + 2] ?? 0) * third,
    );
  }
}

function linearize(profile: ProfileTransform, channel: number, value: number): number {
  const curve = profile.curves[channel];
  if (curve === undefined) return 0;
  return curve(value > 0 ? Math.min(1, value) : 0);
}

function encodeByte(bytes: Uint8Array, linear: number): number {
  if (!(linear > 0)) return 0;
  return bytes[Math.round(Math.min(1, linear) * (ENCODE_STEPS - 1))] ?? 0;
}

function sharedEncodeTable(): Uint8Array {
  encodeTable ??= Uint8Array.from({ length: ENCODE_STEPS }, (_, index) =>
    Math.round(encodeSrgb(index / (ENCODE_STEPS - 1)) * BYTE_MAX),
  );
  return encodeTable;
}
