const DC_CATEGORIES = 12;
const DC_CODE_BITS = 4;
const AC_CODE_BITS = 8;
const AC_SIZES = 11;
const BLOCK_AREA = 64;
const LONGEST_EOB_RUN = 0x7fff;
const ZERO_RUN = 0xf0;

export const ZIGZAG_ORDER = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const AC_SYMBOLS = Array.from({ length: 16 }, (_, run) =>
  Array.from({ length: AC_SIZES }, (_unused, size) => run * 16 + size),
).flat();
const AC_CODES = new Map(AC_SYMBOLS.map((symbol, code) => [symbol, code]));

export type JpegPlane = {
  readonly h: number;
  readonly v: number;
  block(x: number, y: number): ArrayLike<number>;
};

export type JpegScanSpec = {
  readonly components: readonly number[];
  readonly start: number;
  readonly end: number;
  readonly high: number;
  readonly low: number;
};

export type ProgressiveJpeg = {
  readonly width: number;
  readonly height: number;
  readonly planes: readonly JpegPlane[];
  readonly scans?: readonly JpegScanSpec[];
};

class BitWriter {
  readonly bytes: number[] = [];
  private pending = 0;
  private count = 0;

  write(value: number, length: number): void {
    for (let bit = length - 1; bit >= 0; bit--) {
      this.pending = (this.pending << 1) | ((value >> bit) & 1);
      this.count += 1;
      if (this.count === 8) this.emit();
    }
  }

  flush(): void {
    while (this.count > 0) this.write(1, 1);
  }

  private emit(): void {
    this.bytes.push(this.pending);
    if (this.pending === 0xff) this.bytes.push(0);
    this.pending = 0;
    this.count = 0;
  }
}

function segment(marker: number, payload: readonly number[]): number[] {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...payload];
}

function fullScript(components: number): readonly JpegScanSpec[] {
  const all = Array.from({ length: components }, (_, index) => index);
  const bands = (start: number, end: number, high: number, low: number) =>
    all.map((component) => ({ components: [component], start, end, high, low }));
  return [
    { components: all, start: 0, end: 0, high: 0, low: 1 },
    ...bands(1, 5, 0, 2),
    ...bands(6, 63, 0, 2),
    ...bands(1, 63, 2, 1),
    { components: all, start: 0, end: 0, high: 1, low: 0 },
    ...bands(1, 63, 1, 0),
  ];
}

export function buildProgressiveJpeg(jpeg: ProgressiveJpeg): Uint8Array {
  const { width, height, planes } = jpeg;
  const scans = jpeg.scans ?? fullScript(planes.length);
  const acCounts = new Array<number>(16).fill(0);
  acCounts[AC_CODE_BITS - 1] = AC_SYMBOLS.length;
  const dcCounts = new Array<number>(16).fill(0);
  dcCounts[DC_CODE_BITS - 1] = DC_CATEGORIES;
  const bytes = [
    0xff,
    0xd8,
    ...segment(0xdb, [0, ...new Array<number>(BLOCK_AREA).fill(1)]),
    ...segment(0xc2, [
      8,
      height >> 8,
      height & 0xff,
      width >> 8,
      width & 0xff,
      planes.length,
      ...planes.flatMap((plane, index) => [index + 1, plane.h * 16 + plane.v, 0]),
    ]),
    ...segment(0xc4, [
      0x00,
      ...dcCounts,
      ...Array.from({ length: DC_CATEGORIES }, (_, index) => index),
    ]),
    ...segment(0xc4, [0x10, ...acCounts, ...AC_SYMBOLS]),
  ];
  for (const scan of scans) {
    const header = segment(0xda, [
      scan.components.length,
      ...scan.components.flatMap((index) => [index + 1, 0]),
      scan.start,
      scan.end,
      scan.high * 16 + scan.low,
    ]);
    for (const byte of header) bytes.push(byte);
    for (const byte of encodeScan(jpeg, scan)) bytes.push(byte);
  }
  bytes.push(0xff, 0xd9);
  return Uint8Array.from(bytes);
}

function encodeScan(jpeg: ProgressiveJpeg, scan: JpegScanSpec): number[] {
  const writer = new BitWriter();
  if (scan.start === 0) encodeDc(writer, jpeg, scan);
  else encodeAc(writer, jpeg, scan);
  writer.flush();
  return writer.bytes;
}

function geometry(jpeg: ProgressiveJpeg) {
  const maxH = Math.max(...jpeg.planes.map((plane) => plane.h));
  const maxV = Math.max(...jpeg.planes.map((plane) => plane.v));
  return {
    maxH,
    maxV,
    mcuCols: Math.ceil(jpeg.width / (8 * maxH)),
    mcuRows: Math.ceil(jpeg.height / (8 * maxV)),
  };
}

function blocksAlong(size: number, step: number, maximum: number): number {
  return Math.ceil(Math.ceil((size * step) / maximum) / 8);
}

function visitBlocks(
  jpeg: ProgressiveJpeg,
  scan: JpegScanSpec,
  visit: (component: number, x: number, y: number) => void,
): void {
  const { maxH, maxV, mcuCols, mcuRows } = geometry(jpeg);
  const [single] = scan.components;
  if (scan.components.length === 1 && single !== undefined) {
    const plane = jpeg.planes[single];
    if (plane === undefined) return;
    const wide = blocksAlong(jpeg.width, plane.h, maxH);
    const high = blocksAlong(jpeg.height, plane.v, maxV);
    for (let y = 0; y < high; y++) for (let x = 0; x < wide; x++) visit(single, x, y);
    return;
  }
  for (let mcuY = 0; mcuY < mcuRows; mcuY++) {
    for (let mcuX = 0; mcuX < mcuCols; mcuX++) {
      for (const component of scan.components) {
        const plane = jpeg.planes[component];
        if (plane === undefined) continue;
        for (let v = 0; v < plane.v; v++) {
          for (let h = 0; h < plane.h; h++) {
            visit(component, mcuX * plane.h + h, mcuY * plane.v + v);
          }
        }
      }
    }
  }
}

function encodeDc(writer: BitWriter, jpeg: ProgressiveJpeg, scan: JpegScanSpec): void {
  const predictors = jpeg.planes.map(() => 0);
  visitBlocks(jpeg, scan, (component, x, y) => {
    const value = (jpeg.planes[component]?.block(x, y)[0] ?? 0) >> scan.low;
    if (scan.high !== 0) {
      writer.write(value & 1, 1);
      return;
    }
    const difference = value - (predictors[component] ?? 0);
    predictors[component] = value;
    const category = difference === 0 ? 0 : Math.abs(difference).toString(2).length;
    writer.write(category, DC_CODE_BITS);
    writeMagnitude(writer, difference, category);
  });
}

function writeMagnitude(writer: BitWriter, value: number, category: number): void {
  if (category > 0) writer.write(value < 0 ? value + (1 << category) - 1 : value, category);
}

function writeSymbol(writer: BitWriter, symbol: number): void {
  writer.write(AC_CODES.get(symbol) ?? 0, AC_CODE_BITS);
}

type EobRun = { length: number; corrections: number[] };

function flushRun(writer: BitWriter, run: EobRun): void {
  if (run.length === 0) return;
  const bits = 31 - Math.clz32(run.length);
  writeSymbol(writer, bits * 16);
  writer.write(run.length - (1 << bits), bits);
  for (const bit of run.corrections) writer.write(bit, 1);
  run.length = 0;
  run.corrections = [];
}

function encodeAc(writer: BitWriter, jpeg: ProgressiveJpeg, scan: JpegScanSpec): void {
  const run: EobRun = { length: 0, corrections: [] };
  visitBlocks(jpeg, scan, (component, x, y) => {
    const block = jpeg.planes[component]?.block(x, y) ?? [];
    let zeros = 0;
    let corrections: number[] = [];
    let last = scan.start - 1;
    for (let k = scan.start; k <= scan.end; k++) {
      const magnitude = Math.abs(block[ZIGZAG_ORDER[k] ?? 0] ?? 0) >> scan.low;
      if (scan.high === 0 ? magnitude !== 0 : magnitude === 1) last = k;
    }
    for (let k = scan.start; k <= scan.end; k++) {
      const coefficient = block[ZIGZAG_ORDER[k] ?? 0] ?? 0;
      const magnitude = Math.abs(coefficient) >> scan.low;
      if (magnitude === 0) {
        zeros += 1;
        continue;
      }
      const known = scan.high !== 0 && magnitude > 1;
      while (zeros > 15 && k <= last) {
        flushRun(writer, run);
        writeSymbol(writer, ZERO_RUN);
        for (const bit of corrections) writer.write(bit, 1);
        corrections = [];
        zeros -= 16;
      }
      if (known) {
        corrections.push(magnitude & 1);
        continue;
      }
      flushRun(writer, run);
      const size = scan.high === 0 ? magnitude.toString(2).length : 1;
      writeSymbol(writer, zeros * 16 + size);
      if (scan.high === 0) writeMagnitude(writer, Math.sign(coefficient) * magnitude, size);
      else writer.write(coefficient < 0 ? 0 : 1, 1);
      for (const bit of corrections) writer.write(bit, 1);
      corrections = [];
      zeros = 0;
    }
    if (zeros === 0 && corrections.length === 0) return;
    run.length += 1;
    for (const bit of corrections) run.corrections.push(bit);
    if (run.length === LONGEST_EOB_RUN || run.corrections.length > 512) flushRun(writer, run);
  });
  flushRun(writer, run);
}
