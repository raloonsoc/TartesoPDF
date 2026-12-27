import { encodeSrgb } from './cie-color.ts';
import { CURVE_SAMPLES, interpolate } from './icc-curve.ts';

export type ProfileTransform = {
  readonly curves: Float32Array;
  readonly matrix: Float64Array | undefined;
};

export type ProfileRows = {
  readonly table: Uint8Array;
  find(row: Uint8Array | Uint16Array, start: number): number;
  convert(row: Uint8Array | Uint16Array, output: Uint8Array, width: number): void;
};

const ENCODE_STEPS = 4096;
const BYTE_MAX = 255;

let encodeTable: Uint8Array | undefined;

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
  for (let row = 0; row < 3; row++) {
    const linear =
      (matrix[row * 3] ?? 0) * first +
      (matrix[row * 3 + 1] ?? 0) * second +
      (matrix[row * 3 + 2] ?? 0) * third;
    rgb[row] = encodeByte(bytes, linear) / BYTE_MAX;
  }
}

export function createProfileRows(
  profile: ProfileTransform,
  ranges: Float64Array,
  decode: Float64Array,
  maxSample: number,
): ProfileRows {
  const bytes = sharedEncodeTable();
  const { matrix } = profile;
  const levels = maxSample + 1;
  const table = new Uint8Array(3);
  const linear = (channel: number, sample: number): number => {
    const low = decode[2 * channel] ?? 0;
    const high = decode[2 * channel + 1] ?? 1;
    const value = low + (sample / maxSample) * (high - low);
    const bounded = Math.min(
      ranges[2 * channel + 1] ?? 1,
      Math.max(ranges[2 * channel] ?? 0, value),
    );
    return linearize(profile, channel, bounded);
  };
  if (matrix === undefined) {
    const grays = new Uint8Array(levels);
    for (let sample = 0; sample < levels; sample++) {
      grays[sample] = encodeByte(bytes, linear(0, sample));
    }
    return {
      table,
      find(row, start) {
        table.fill(grays[row[start] ?? 0] ?? 0);
        return 0;
      },
      convert(row, output, width) {
        for (let x = 0; x < width; x++) {
          const gray = grays[row[x] ?? 0] ?? 0;
          output[3 * x] = gray;
          output[3 * x + 1] = gray;
          output[3 * x + 2] = gray;
        }
      },
    };
  }
  const parts = new Float32Array(levels * 9);
  for (let channel = 0; channel < 3; channel++) {
    for (let sample = 0; sample < levels; sample++) {
      const level = linear(channel, sample);
      for (let output = 0; output < 3; output++) {
        parts[(channel * levels + sample) * 3 + output] =
          (matrix[output * 3 + channel] ?? 0) * level;
      }
    }
  }
  const convertAt = (
    row: Uint8Array | Uint16Array,
    start: number,
    output: Uint8Array,
    offset: number,
  ): void => {
    const first = (row[start] ?? 0) * 3;
    const second = (levels + (row[start + 1] ?? 0)) * 3;
    const third = (2 * levels + (row[start + 2] ?? 0)) * 3;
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

function linearize(profile: ProfileTransform, channel: number, value: number): number {
  const bounded = value > 0 ? Math.min(1, value) : 0;
  return interpolate(profile.curves, channel * CURVE_SAMPLES, CURVE_SAMPLES, bounded);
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
