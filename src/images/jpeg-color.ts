const CHROMA_ZERO = 128;
const BYTE_VALUES = 256;
const MAX_CHANNEL = 255;
const RED_CR = 1.402;
const GREEN_CB = 0.344136;
const GREEN_CR = 0.714136;
const BLUE_CB = 1.772;
const FRACTION_BITS = 16;
const ONE = 1 << FRACTION_BITS;
const FRACTION_MASK = ONE - 1;
const ROUNDING_DOUBT = 2;

const RED_SHIFTS = shifts(RED_CR);
const BLUE_SHIFTS = shifts(BLUE_CB);
const GREEN_BLUE_PARTS = greenParts(GREEN_CB, ONE / 2);
const GREEN_RED_PARTS = greenParts(GREEN_CR, 0);
const CLAMP = createClamp();

export type ChromaLayout =
  | { readonly kind: 'full' }
  | { readonly kind: 'halved' }
  | {
      readonly kind: 'mapped';
      readonly lumaMap: Uint32Array;
      readonly blueMap: Uint32Array;
      readonly redMap: Uint32Array;
    };

export function chooseChromaLayout(
  lumaMap: Uint32Array,
  blueMap: Uint32Array,
  redMap: Uint32Array,
): ChromaLayout {
  if (follows(lumaMap, 0)) {
    if (follows(blueMap, 0) && follows(redMap, 0)) return { kind: 'full' };
    if (follows(blueMap, 1) && follows(redMap, 1)) return { kind: 'halved' };
  }
  return { kind: 'mapped', lumaMap, blueMap, redMap };
}

export function convertYcc(
  output: Uint8Array,
  step: number,
  layout: ChromaLayout,
  luma: Uint8Array,
  lumaBase: number,
  blueChroma: Uint8Array,
  blueBase: number,
  redChroma: Uint8Array,
  redBase: number,
): void {
  const width = output.length / step;
  if (layout.kind === 'halved') {
    for (let x = 0; x < width; x += 2) {
      const cb = blueChroma[blueBase + (x >> 1)] ?? 0;
      const cr = redChroma[redBase + (x >> 1)] ?? 0;
      const red = RED_SHIFTS[cr] ?? 0;
      const blue = BLUE_SHIFTS[cb] ?? 0;
      const green = greenShift(cb, cr);
      const end = x + 1 < width ? x + 2 : width;
      for (let column = x; column < end; column++) {
        const y = luma[lumaBase + column] ?? 0;
        const at = column * step;
        output[at] = CLAMP[BYTE_VALUES + y + red] ?? 0;
        output[at + 1] =
          green === undefined ? exactGreen(y, cb, cr) : (CLAMP[BYTE_VALUES + y + green] ?? 0);
        output[at + 2] = CLAMP[BYTE_VALUES + y + blue] ?? 0;
      }
    }
    return;
  }
  const mapped = layout.kind === 'mapped' ? layout : undefined;
  for (let x = 0; x < width; x++) {
    const y = luma[lumaBase + (mapped === undefined ? x : (mapped.lumaMap[x] ?? 0))] ?? 0;
    const cb = blueChroma[blueBase + (mapped === undefined ? x : (mapped.blueMap[x] ?? 0))] ?? 0;
    const cr = redChroma[redBase + (mapped === undefined ? x : (mapped.redMap[x] ?? 0))] ?? 0;
    const green = greenShift(cb, cr);
    const at = x * step;
    output[at] = CLAMP[BYTE_VALUES + y + (RED_SHIFTS[cr] ?? 0)] ?? 0;
    output[at + 1] =
      green === undefined ? exactGreen(y, cb, cr) : (CLAMP[BYTE_VALUES + y + green] ?? 0);
    output[at + 2] = CLAMP[BYTE_VALUES + y + (BLUE_SHIFTS[cb] ?? 0)] ?? 0;
  }
}

function greenShift(cb: number, cr: number): number | undefined {
  const sum = (GREEN_BLUE_PARTS[cb] ?? 0) + (GREEN_RED_PARTS[cr] ?? 0);
  if (((sum + ROUNDING_DOUBT) & FRACTION_MASK) < 2 * ROUNDING_DOUBT) return undefined;
  return sum >> FRACTION_BITS;
}

function exactGreen(y: number, cb: number, cr: number): number {
  const value = y - GREEN_CB * (cb - CHROMA_ZERO) - GREEN_CR * (cr - CHROMA_ZERO);
  if (value <= 0) return 0;
  if (value >= MAX_CHANNEL) return MAX_CHANNEL;
  return Math.round(value);
}

function follows(map: Uint32Array, halvings: number): boolean {
  for (let x = 0; x < map.length; x++) {
    if (map[x] !== x >> halvings) return false;
  }
  return true;
}

function shifts(factor: number): Int16Array {
  return Int16Array.from({ length: BYTE_VALUES }, (_, value) =>
    Math.round(factor * (value - CHROMA_ZERO)),
  );
}

function greenParts(factor: number, bias: number): Int32Array {
  return Int32Array.from(
    { length: BYTE_VALUES },
    (_, value) => Math.round(-factor * (value - CHROMA_ZERO) * ONE) + bias,
  );
}

function createClamp(): Uint8Array {
  return Uint8Array.from({ length: 3 * BYTE_VALUES }, (_, index) =>
    Math.max(0, Math.min(MAX_CHANNEL, index - BYTE_VALUES)),
  );
}
