const CHANNELS = 4;
const PROBE = new Uint8ClampedArray(CHANNELS);
const PROBE_WORD = new Int32Array(PROBE.buffer);
const VIEWS = new WeakMap<Uint8ClampedArray, Int32Array>();

export function packWord(red: number, green: number, blue: number, alpha: number): number {
  PROBE[0] = red;
  PROBE[1] = green;
  PROBE[2] = blue;
  PROBE[3] = alpha;
  return PROBE_WORD[0] ?? 0;
}

export function pixelWords(pixels: Uint8ClampedArray): Int32Array | undefined {
  const known = VIEWS.get(pixels);
  if (known !== undefined) return known;
  if (pixels.byteOffset % CHANNELS !== 0) return undefined;
  const words = new Int32Array(pixels.buffer, pixels.byteOffset, pixels.length / CHANNELS);
  VIEWS.set(pixels, words);
  return words;
}
