import { ImageError } from './image-error.ts';

const BYTE_MASK = 0xff;
const RESTART_FIRST = 0xd0;
const RESTART_LAST = 0xd7;
const MARKER_PREFIX = 0xff;
const BYTE_STUFFED = 0x00;

export type EntropyState = {
  readonly data: Uint8Array;
  position: number;
  bitBuffer: number;
  bitCount: number;
};

export function createEntropyState(data: Uint8Array, position: number): EntropyState {
  return { data, position, bitBuffer: 0, bitCount: 0 };
}

export function readEntropyBit(state: EntropyState): number {
  if (state.bitCount === 0) {
    state.bitBuffer = nextEntropyByte(state);
    state.bitCount = 8;
  }
  state.bitCount -= 1;
  return (state.bitBuffer >> state.bitCount) & 1;
}

export function readEntropyBits(state: EntropyState, count: number): number {
  let value = 0;
  for (let index = 0; index < count; index++) {
    value = (value << 1) | readEntropyBit(state);
  }
  return value;
}

export function receiveExtended(state: EntropyState, category: number): number {
  if (category === 0) return 0;
  const bits = readEntropyBits(state, category);
  const threshold = 1 << (category - 1);
  if (bits >= threshold) return bits;
  return bits - (1 << category) + 1;
}

export function alignEntropy(state: EntropyState): void {
  state.bitBuffer = 0;
  state.bitCount = 0;
}

export function consumeRestartMarker(state: EntropyState): void {
  alignEntropy(state);
  const { data } = state;
  if (state.position >= data.length) throw new ImageError('Falta el marcador de reinicio JPEG');
  let marker = data[state.position];
  if (marker !== MARKER_PREFIX) {
    throw new ImageError(
      `Se esperaba un marcador de reinicio JPEG en la posición ${state.position}`,
    );
  }
  while (state.position < data.length && data[state.position] === MARKER_PREFIX) {
    state.position += 1;
  }
  marker = data[state.position];
  if (marker === undefined || marker < RESTART_FIRST || marker > RESTART_LAST) {
    throw new ImageError('Marcador de reinicio JPEG inválido');
  }
  state.position += 1;
}

function nextEntropyByte(state: EntropyState): number {
  const { data } = state;
  if (state.position >= data.length) throw new ImageError('El stream JPEG está truncado');
  const value = data[state.position] ?? 0;
  state.position += 1;
  if (value !== MARKER_PREFIX) return value;
  if (state.position >= data.length) throw new ImageError('El stream JPEG está truncado tras 0xFF');
  while (state.position < data.length && data[state.position] === MARKER_PREFIX) {
    state.position += 1;
  }
  const next = data[state.position];
  if (next === undefined) throw new ImageError('El stream JPEG está truncado tras 0xFF');
  state.position += 1;
  if (next === BYTE_STUFFED) return BYTE_MASK;
  throw new ImageError(`Marcador inesperado 0x${next.toString(16)} dentro del scan JPEG`);
}
