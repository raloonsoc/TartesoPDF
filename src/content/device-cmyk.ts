const DEGREE = 4;
const INKS = 4;
const CHANNELS = 3;
const NODES = 9;
const LAST_NODE = NODES - 1;
const MAX_CHANNEL = 255;

const COEFFICIENTS: readonly (readonly [number, number, number])[] = [
  [255, 255, 255],
  [-238.41, -246.08, -248.64],
  [33.19, 68.98, 109.35],
  [73.37, 26.31, -51.22],
  [-86.82, -74.85, -34.35],
  [12.29, -15.57, -210.93],
  [-9, 10.75, 268.76],
  [-13.5, 1.51, -247.12],
  [-1.5, 1.08, 129.61],
  [-30.73, -0.69, 22.16],
  [7.3, -7.33, -66.52],
  [7.02, 1.86, 85.54],
  [36.97, 1.91, -29.72],
  [-4.51, 1.83, 36.86],
  [-15.22, 1.17, -24.89],
  [-2.46, -217.86, -127.27],
  [5.8, 296.03, 140.88],
  [-44.33, -287.71, -122.23],
  [18.99, 131.8, 66.92],
  [-14.39, 10.06, 112.15],
  [27.34, 2.48, -109.29],
  [4.19, -13.01, 45.9],
  [-7.1, 7.5, 13.82],
  [-1, 8.44, -51.83],
  [-1.31, -10.46, 39.96],
  [-61.86, 21.96, 7.87],
  [48.65, -130.44, -16.4],
  [15.83, 140.53, 20.94],
  [24.02, 7.42, -17.39],
  [-14.67, -26.26, 15.48],
  [12.95, -0.85, -10.56],
  [69.64, 34.6, 7.72],
  [-26.77, 65.16, -4.35],
  [-16.27, 18.89, 2.49],
  [-24.97, -84.76, -4.08],
  [-269.35, -109.9, -23.27],
  [334.52, 134.33, 19.34],
  [-265.35, -100.01, -11.03],
  [126.78, 55, 14.22],
  [48.02, 16.52, 44.22],
  [-61.74, -2.19, -55.57],
  [17.97, -3.44, -20.85],
  [-4.7, -4.18, 55.48],
  [-3.45, -1.28, -51.22],
  [-0.62, 1.26, 49.15],
  [180.36, 95.56, 20.26],
  [-66.23, -97.69, -14.44],
  [4.74, 35.2, 3.02],
  [-73.06, -2.25, -48.2],
  [-2.62, 16.66, 68.39],
  [-6.76, 1.12, -65.64],
  [-163.21, -6.1, 6.03],
  [-31.84, -83.78, -12.13],
  [2.13, -24.45, 10.83],
  [28.92, 80.31, 0.62],
  [-52.31, 36.36, 8.34],
  [-10.95, -34.04, 16.72],
  [92.32, 10.56, -6.05],
  [52.69, -10.91, -38.23],
  [39.95, 3.12, 44.35],
  [8.85, 1.51, -45.21],
  [133.84, -19.1, 8.8],
  [4.35, 44.15, -8.08],
  [73.34, 4.48, 30.74],
  [150.58, -36.62, -3.28],
  [-119.8, -13.97, -4.7],
  [-31.63, -2.13, -12.35],
  [-91.19, 2.77, 19.38],
  [-251.62, 7.64, -8.14],
  [169.32, 6.11, 3.88],
];

const MAX_NODE = 0xff00;
const HALF_NODE = MAX_NODE / 2;
const AXIS_BITS = 2;
const AXIS_MASK = INKS - 1;
const CYAN_STRIDE = NODES ** 3 * CHANNELS;
const MAGENTA_STRIDE = NODES ** 2 * CHANNELS;
const YELLOW_STRIDE = NODES * CHANNELS;
const BLACK_STRIDE = CHANNELS;

const lattice = new Uint16Array(NODES ** INKS * CHANNELS);
const ready = new Uint8Array(lattice.length);
const strides = Int32Array.of(CYAN_STRIDE, MAGENTA_STRIDE, YELLOW_STRIDE, BLACK_STRIDE);

export function writeCmykRgb(
  cyan: number,
  magenta: number,
  yellow: number,
  black: number,
  rgb: Float64Array,
): void {
  const packed = convert(toByte(cyan), toByte(magenta), toByte(yellow), toByte(black));
  rgb[0] = (packed >>> 16) / MAX_CHANNEL;
  rgb[1] = ((packed >>> 8) & MAX_CHANNEL) / MAX_CHANNEL;
  rgb[2] = (packed & MAX_CHANNEL) / MAX_CHANNEL;
}

export function writeCmykRow(row: Uint8Array, output: Uint8Array, width: number): void {
  let inks = -1;
  let packed = 0;
  for (let x = 0; x < width; x++) {
    const source = x * INKS;
    const cyan = row[source] ?? 0;
    const magenta = row[source + 1] ?? 0;
    const yellow = row[source + 2] ?? 0;
    const black = row[source + 3] ?? 0;
    const next = ((cyan << 24) | (magenta << 16) | (yellow << 8) | black) >>> 0;
    if (next !== inks) {
      inks = next;
      packed = convert(cyan, magenta, yellow, black);
    }
    const destination = x * CHANNELS;
    output[destination] = packed >>> 16;
    output[destination + 1] = packed >>> 8;
    output[destination + 2] = packed;
  }
}

function toByte(value: number): number {
  return value > 0 ? Math.round(Math.min(1, value) * MAX_CHANNEL) : 0;
}

function convert(cyan: number, magenta: number, yellow: number, black: number): number {
  const cyanNode = nodeBelow(cyan);
  const magentaNode = nodeBelow(magenta);
  const yellowNode = nodeBelow(yellow);
  const blackNode = nodeBelow(black);
  const a = rank(cyan, cyanNode, 0);
  const b = rank(magenta, magentaNode, 1);
  const c = rank(yellow, yellowNode, 2);
  const d = rank(black, blackNode, 3);
  const high = Math.max(a, b);
  const low = Math.min(a, b);
  const upper = Math.max(c, d);
  const lower = Math.min(c, d);
  const first = Math.max(high, upper);
  const last = Math.min(low, lower);
  const middle = Math.min(high, upper);
  const other = Math.max(low, lower);
  const second = Math.max(middle, other);
  const third = Math.min(middle, other);

  const start =
    cyanNode * CYAN_STRIDE +
    magentaNode * MAGENTA_STRIDE +
    yellowNode * YELLOW_STRIDE +
    blackNode * BLACK_STRIDE;
  const one = start + (strides[first & AXIS_MASK] ?? 0);
  const two = one + (strides[second & AXIS_MASK] ?? 0);
  const three = two + (strides[third & AXIS_MASK] ?? 0);
  const four = three + (strides[last & AXIS_MASK] ?? 0);
  if (ready[start] !== 1) fillNode(start);
  if (ready[one] !== 1) fillNode(one);
  if (ready[two] !== 1) fillNode(two);
  if (ready[three] !== 1) fillNode(three);
  if (ready[four] !== 1) fillNode(four);
  const startWeight = MAX_CHANNEL - (first >> AXIS_BITS);
  const oneWeight = (first >> AXIS_BITS) - (second >> AXIS_BITS);
  const twoWeight = (second >> AXIS_BITS) - (third >> AXIS_BITS);
  const threeWeight = (third >> AXIS_BITS) - (last >> AXIS_BITS);
  const fourWeight = last >> AXIS_BITS;

  let packed = 0;
  for (let channel = 0; channel < CHANNELS; channel++) {
    const sum =
      startWeight * (lattice[start + channel] ?? 0) +
      oneWeight * (lattice[one + channel] ?? 0) +
      twoWeight * (lattice[two + channel] ?? 0) +
      threeWeight * (lattice[three + channel] ?? 0) +
      fourWeight * (lattice[four + channel] ?? 0);
    packed = (packed << 8) | (((sum + HALF_NODE) / MAX_NODE) | 0);
  }
  return packed;
}

function nodeBelow(value: number): number {
  return Math.min(LAST_NODE - 1, ((value * LAST_NODE) / MAX_CHANNEL) | 0);
}

function rank(value: number, node: number, axis: number): number {
  return ((value * LAST_NODE - node * MAX_CHANNEL) << AXIS_BITS) | axis;
}

function fillNode(offset: number): void {
  ready[offset] = 1;
  const node = offset / CHANNELS;
  const cyan = (Math.floor(node / NODES ** 3) % NODES) / LAST_NODE;
  const magenta = (Math.floor(node / NODES ** 2) % NODES) / LAST_NODE;
  const yellow = (Math.floor(node / NODES) % NODES) / LAST_NODE;
  const black = (node % NODES) / LAST_NODE;
  let row = 0;
  let red = 0;
  let green = 0;
  let blue = 0;
  let cyanPower = 1;
  for (let c = 0; c <= DEGREE; c++) {
    let magentaPower = cyanPower;
    for (let m = c; m <= DEGREE; m++) {
      let yellowPower = magentaPower;
      for (let y = m; y <= DEGREE; y++) {
        let term = yellowPower;
        for (let k = y; k <= DEGREE; k++) {
          const weights = COEFFICIENTS[row++];
          red += term * (weights?.[0] ?? 0);
          green += term * (weights?.[1] ?? 0);
          blue += term * (weights?.[2] ?? 0);
          term *= black;
        }
        yellowPower *= yellow;
      }
      magentaPower *= magenta;
    }
    cyanPower *= cyan;
  }
  lattice[offset] = toNode(red);
  lattice[offset + 1] = toNode(green);
  lattice[offset + 2] = toNode(blue);
}

function toNode(level: number): number {
  return (Math.min(MAX_CHANNEL, Math.max(0, level)) * MAX_NODE) / MAX_CHANNEL + 0.5;
}
