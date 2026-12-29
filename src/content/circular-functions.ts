export const DEGREES_PER_RADIAN = 180 / Math.PI;
const QUARTERS_PER_RADIAN = 2 / Math.PI;
const QUARTER_HIGH = 1.5707963267341256;
const QUARTER_LOW = 6.077100506506192e-11;
const INTEGER_IN_LOW_BITS = 3 * 2 ** 51;
const MAX_DEGREES = 9e7;

export function sineOfDegrees(degrees: number): number {
  const radians = degrees / DEGREES_PER_RADIAN;
  return Math.abs(degrees) <= MAX_DEGREES ? circular(radians, 0) : Math.sin(radians);
}

export function cosineOfDegrees(degrees: number): number {
  const radians = degrees / DEGREES_PER_RADIAN;
  return Math.abs(degrees) <= MAX_DEGREES ? circular(radians, 1) : Math.cos(radians);
}

function circular(radians: number, phase: number): number {
  const turned = radians * QUARTERS_PER_RADIAN + INTEGER_IN_LOW_BITS - INTEGER_IN_LOW_BITS;
  const near = radians - turned * QUARTER_HIGH;
  const correction = turned * QUARTER_LOW;
  const angle = near - correction;
  const rest = near - angle - correction;
  const quadrant = turned + phase;
  const value = (quadrant & 1) === 0 ? sine(angle, rest) : cosine(angle, rest);
  return (quadrant & 2) === 0 ? value : -value;
}

function sine(angle: number, rest: number): number {
  const square = angle * angle;
  const sixth = square * (square * square);
  const first =
    8.33333333332249e-3 + square * (-1.984126982985795e-4 + square * 2.7557313707070068e-6);
  const tail = first + sixth * (-2.5050760253406863e-8 + square * 1.58969099521155e-10);
  const cube = square * angle;
  const fall = square * (rest * 0.5 - cube * tail) - rest;
  return angle - (fall - cube * -1.6666666666666632e-1);
}

function cosine(angle: number, rest: number): number {
  const square = angle * angle;
  const fourth = square * square;
  const first =
    4.16666666666666e-2 + square * (-1.388888888887411e-3 + square * 2.480158728947673e-5);
  const last =
    -2.7557314351390663e-7 + square * (2.087572321298175e-9 + square * -1.1359647557788195e-11);
  const tail = square * first + fourth * fourth * last;
  const half = square * 0.5;
  const base = 1 - half;
  return base + (1 - base - half + (square * tail - angle * rest));
}
