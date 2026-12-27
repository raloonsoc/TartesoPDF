export type WhitePoint = readonly [number, number, number];

const SRGB_WHITE: WhitePoint = [0.9505, 1, 1.089];
const XYZ_TO_SRGB = Float64Array.of(
  3.2406,
  -1.5372,
  -0.4986,
  -0.9689,
  1.8758,
  0.0415,
  0.0557,
  -0.204,
  1.057,
);
const BRADFORD = Float64Array.of(
  0.8951,
  0.2664,
  -0.1614,
  -0.7502,
  1.7135,
  0.0367,
  0.0389,
  -0.0685,
  1.0296,
);
const BRADFORD_INVERSE = Float64Array.of(
  0.9869929,
  -0.1470543,
  0.1599627,
  0.4323053,
  0.5183603,
  0.0492912,
  -0.0085287,
  0.0400428,
  0.9684867,
);
const SRGB_LINEAR_LIMIT = 0.0031308;
const SRGB_LINEAR_SLOPE = 12.92;
const SRGB_SCALE = 1.055;
const SRGB_OFFSET = 0.055;
const SRGB_EXPONENT = 1 / 2.4;
const LAB_KNEE = 6 / 29;
const LAB_LINEAR_SLOPE = 108 / 841;
const LAB_LINEAR_OFFSET = 4 / 29;

export function adaptationToSrgb(white: WhitePoint): Float64Array {
  const source = transform(BRADFORD, white);
  const target = transform(BRADFORD, SRGB_WHITE);
  const scaled = BRADFORD.slice();
  for (let row = 0; row < 3; row++) {
    const factor = (target[row] ?? 1) / (source[row] ?? 1);
    for (let column = 0; column < 3; column++) {
      scaled[row * 3 + column] = (scaled[row * 3 + column] ?? 0) * factor;
    }
  }
  return multiply3(XYZ_TO_SRGB, multiply3(BRADFORD_INVERSE, scaled));
}

export function writeSrgb(
  toLinear: Float64Array,
  x: number,
  y: number,
  z: number,
  rgb: Float64Array,
): void {
  for (let row = 0; row < 3; row++) {
    const offset = row * 3;
    const linear =
      (toLinear[offset] ?? 0) * x +
      (toLinear[offset + 1] ?? 0) * y +
      (toLinear[offset + 2] ?? 0) * z;
    rgb[row] = encodeSrgb(linear);
  }
}

export function labToXyzRatio(value: number): number {
  return value >= LAB_KNEE ? value ** 3 : LAB_LINEAR_SLOPE * (value - LAB_LINEAR_OFFSET);
}

export function encodeSrgb(linear: number): number {
  if (!(linear > 0)) return 0;
  if (linear >= 1) return 1;
  if (linear <= SRGB_LINEAR_LIMIT) return linear * SRGB_LINEAR_SLOPE;
  return SRGB_SCALE * linear ** SRGB_EXPONENT - SRGB_OFFSET;
}

function transform(matrix: Float64Array, vector: WhitePoint): number[] {
  return [0, 1, 2].map(
    (row) =>
      (matrix[row * 3] ?? 0) * vector[0] +
      (matrix[row * 3 + 1] ?? 0) * vector[1] +
      (matrix[row * 3 + 2] ?? 0) * vector[2],
  );
}

export function multiply3(left: Float64Array, right: Float64Array): Float64Array {
  const product = new Float64Array(9);
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      let sum = 0;
      for (let inner = 0; inner < 3; inner++) {
        sum += (left[row * 3 + inner] ?? 0) * (right[inner * 3 + column] ?? 0);
      }
      product[row * 3 + column] = sum;
    }
  }
  return product;
}
