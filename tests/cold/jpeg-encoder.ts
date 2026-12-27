const BLOCK_SIDE = 8;
const BLOCK_SAMPLES = 64;
const LEVEL_SHIFT = 128;
const CODE_BITS = 8;
const DC_CATEGORIES = 12;
const MAX_AC_CATEGORY = 10;
const MAX_ZERO_RUN = 15;
const END_OF_BLOCK = 0x00;
const ZERO_RUN = 0xf0;
const RESTART_PADDING = 0xff;

const ZIGZAG = Array.from({ length: BLOCK_SAMPLES }, (_, index) => index).sort((left, right) => {
  const diagonal = (index: number) => Math.floor(index / BLOCK_SIDE) + (index % BLOCK_SIDE);
  const along = (index: number) =>
    diagonal(index) % 2 === 0 ? index % BLOCK_SIDE : Math.floor(index / BLOCK_SIDE);
  return diagonal(left) - diagonal(right) || along(left) - along(right);
});

const COSINES = Float64Array.from({ length: BLOCK_SAMPLES }, (_, index) => {
  const frequency = Math.floor(index / BLOCK_SIDE);
  const position = index % BLOCK_SIDE;
  const scale = frequency === 0 ? Math.SQRT1_2 : 1;
  return (scale / 2) * Math.cos(((2 * position + 1) * frequency * Math.PI) / (2 * BLOCK_SIDE));
});

const AC_SYMBOLS = [
  END_OF_BLOCK,
  ZERO_RUN,
  ...Array.from({ length: (MAX_ZERO_RUN + 1) * MAX_AC_CATEGORY }, (_, index) => {
    const run = Math.floor(index / MAX_AC_CATEGORY);
    return (run << 4) | ((index % MAX_AC_CATEGORY) + 1);
  }),
];

class BitWriter {
  readonly bytes: number[] = [];
  private pending = 0;
  private count = 0;

  write(value: number, length: number): void {
    for (let bit = length - 1; bit >= 0; bit -= 1) {
      this.pending = (this.pending << 1) | ((value >> bit) & 1);
      this.count += 1;
      if (this.count === CODE_BITS) this.emit();
    }
  }

  finish(): void {
    while (this.count !== 0) this.write(1, 1);
  }

  private emit(): void {
    this.bytes.push(this.pending);
    if (this.pending === RESTART_PADDING) this.bytes.push(0);
    this.pending = 0;
    this.count = 0;
  }
}

function segment(marker: number, payload: readonly number[]): number[] {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...payload];
}

function huffmanSegment(table: number, symbols: readonly number[]): number[] {
  const counts = new Array<number>(16).fill(0);
  counts[CODE_BITS - 1] = symbols.length;
  return segment(0xc4, [table, ...counts, ...symbols]);
}

function transform(block: Float64Array, output: Int32Array): void {
  const rows = new Float64Array(BLOCK_SAMPLES);
  for (let row = 0; row < BLOCK_SIDE; row += 1) {
    for (let frequency = 0; frequency < BLOCK_SIDE; frequency += 1) {
      let sum = 0;
      for (let x = 0; x < BLOCK_SIDE; x += 1) {
        sum += (block[row * BLOCK_SIDE + x] ?? 0) * (COSINES[frequency * BLOCK_SIDE + x] ?? 0);
      }
      rows[row * BLOCK_SIDE + frequency] = sum;
    }
  }
  for (let column = 0; column < BLOCK_SIDE; column += 1) {
    for (let frequency = 0; frequency < BLOCK_SIDE; frequency += 1) {
      let sum = 0;
      for (let y = 0; y < BLOCK_SIDE; y += 1) {
        sum += (rows[y * BLOCK_SIDE + column] ?? 0) * (COSINES[frequency * BLOCK_SIDE + y] ?? 0);
      }
      output[frequency * BLOCK_SIDE + column] = Math.round(sum);
    }
  }
}

function writeValue(writer: BitWriter, value: number, category: number): void {
  writer.write(value < 0 ? value + (1 << category) - 1 : value, category);
}

function categoryOf(value: number): number {
  return value === 0 ? 0 : 32 - Math.clz32(Math.abs(value));
}

function writeBlock(writer: BitWriter, coefficients: Int32Array, previousDc: number): number {
  const dc = coefficients[0] ?? 0;
  const difference = dc - previousDc;
  writer.write(categoryOf(difference), CODE_BITS);
  writeValue(writer, difference, categoryOf(difference));
  let zeros = 0;
  for (let index = 1; index < BLOCK_SAMPLES; index += 1) {
    const value = coefficients[ZIGZAG[index] ?? 0] ?? 0;
    if (value === 0) {
      zeros += 1;
      continue;
    }
    for (; zeros > MAX_ZERO_RUN; zeros -= MAX_ZERO_RUN + 1) {
      writer.write(AC_SYMBOLS.indexOf(ZERO_RUN), CODE_BITS);
    }
    const category = categoryOf(value);
    writer.write(AC_SYMBOLS.indexOf((zeros << 4) | category), CODE_BITS);
    writeValue(writer, value, category);
    zeros = 0;
  }
  if (zeros > 0) writer.write(AC_SYMBOLS.indexOf(END_OF_BLOCK), CODE_BITS);
  return dc;
}

export function encodeGrayJpeg(samples: Uint8Array, width: number, height: number): Uint8Array {
  const writer = new BitWriter();
  const block = new Float64Array(BLOCK_SAMPLES);
  const coefficients = new Int32Array(BLOCK_SAMPLES);
  let previousDc = 0;
  for (let top = 0; top < height; top += BLOCK_SIDE) {
    for (let left = 0; left < width; left += BLOCK_SIDE) {
      for (let index = 0; index < BLOCK_SAMPLES; index += 1) {
        const x = Math.min(width - 1, left + (index % BLOCK_SIDE));
        const y = Math.min(height - 1, top + Math.floor(index / BLOCK_SIDE));
        block[index] = (samples[y * width + x] ?? 0) - LEVEL_SHIFT;
      }
      transform(block, coefficients);
      previousDc = writeBlock(writer, coefficients, previousDc);
    }
  }
  writer.finish();
  const header = [
    0xff,
    0xd8,
    ...segment(0xdb, [0, ...new Array<number>(BLOCK_SAMPLES).fill(1)]),
    ...segment(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]),
    ...huffmanSegment(
      0x00,
      Array.from({ length: DC_CATEGORIES }, (_, index) => index),
    ),
    ...huffmanSegment(0x10, AC_SYMBOLS),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
  ];
  const bytes = new Uint8Array(header.length + writer.bytes.length + 2);
  bytes.set(header);
  bytes.set(writer.bytes, header.length);
  bytes.set([0xff, 0xd9], header.length + writer.bytes.length);
  return bytes;
}
