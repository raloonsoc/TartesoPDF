const DC_CATEGORIES = 12;
const DC_CODE_BITS = 4;
const NEUTRAL_SAMPLE = 128;
const DC_SCALE = 8;

function segment(marker: number, payload: readonly number[]): number[] {
  const length = payload.length + 2;
  return [0xff, marker, length >> 8, length & 0xff, ...payload];
}

export function buildFlatJpeg(samples: readonly number[], adobeTransform?: number): Uint8Array {
  const components = samples.map((_, index) => index + 1);
  const adobe =
    adobeTransform === undefined
      ? []
      : segment(0xee, [...Buffer.from('Adobe'), 0, 100, 0, 0, 0, 0, adobeTransform]);
  const quantization = segment(0xdb, [0, ...new Array<number>(64).fill(1)]);
  const frame = segment(0xc0, [
    8,
    0,
    8,
    0,
    8,
    samples.length,
    ...components.flatMap((id) => [id, 0x11, 0]),
  ]);
  const categories = Array.from({ length: DC_CATEGORIES }, (_, index) => index);
  const dcCounts = new Array<number>(16).fill(0);
  dcCounts[DC_CODE_BITS - 1] = DC_CATEGORIES;
  const huffman = [
    ...segment(0xc4, [0x00, ...dcCounts, ...categories]),
    ...segment(0xc4, [0x10, 1, ...new Array<number>(15).fill(0), 0x00]),
  ];
  const scan = segment(0xda, [samples.length, ...components.flatMap((id) => [id, 0]), 0, 63, 0]);
  return Uint8Array.from([
    0xff,
    0xd8,
    ...adobe,
    ...quantization,
    ...frame,
    ...huffman,
    ...scan,
    ...encodeBlocks(samples),
    0xff,
    0xd9,
  ]);
}

function encodeBlocks(samples: readonly number[]): number[] {
  let bits = '';
  for (const sample of samples) {
    const coefficient = (sample - NEUTRAL_SAMPLE) * DC_SCALE;
    const category = coefficient === 0 ? 0 : Math.abs(coefficient).toString(2).length;
    const magnitude = coefficient < 0 ? coefficient + (1 << category) - 1 : coefficient;
    bits += category.toString(2).padStart(DC_CODE_BITS, '0');
    if (category > 0) bits += magnitude.toString(2).padStart(category, '0');
    bits += '0';
  }
  const bytes: number[] = [];
  for (let start = 0; start < bits.length; start += 8) {
    const byte = Number.parseInt(bits.slice(start, start + 8).padEnd(8, '1'), 2);
    bytes.push(byte);
    if (byte === 0xff) bytes.push(0);
  }
  return bytes;
}
