import { ImageError } from './image-error.ts';

const RESTART_FIRST = 0xd0;
const RESTART_LAST = 0xd7;
const MARKER_PREFIX = 0xff;
const BYTE_STUFFED = 0x00;
const REFILL_LIMIT = 24;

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
  if (state.bitCount === 0) requireEntropyBits(state, 1);
  state.bitCount -= 1;
  return (state.bitBuffer >>> state.bitCount) & 1;
}

export function readEntropyBits(state: EntropyState, count: number): number {
  if (state.bitCount < count) requireEntropyBits(state, count);
  state.bitCount -= count;
  return (state.bitBuffer >>> state.bitCount) & ((1 << count) - 1);
}

export function fillEntropy(state: EntropyState): void {
  const { data } = state;
  let { position, bitBuffer, bitCount } = state;
  while (bitCount <= REFILL_LIMIT && position < data.length) {
    const value = data[position] ?? 0;
    let next = position + 1;
    if (value === MARKER_PREFIX) {
      while (data[next] === MARKER_PREFIX) next += 1;
      if (data[next] !== BYTE_STUFFED) break;
      next += 1;
    }
    bitBuffer = (bitBuffer << 8) | value;
    bitCount += 8;
    position = next;
  }
  state.position = position;
  state.bitBuffer = bitBuffer;
  state.bitCount = bitCount;
}

function requireEntropyBits(state: EntropyState, count: number): void {
  fillEntropy(state);
  if (state.bitCount < count) failEntropy(state);
}

export function receiveExtended(state: EntropyState, category: number): number {
  if (category === 0) return 0;
  const bits = readEntropyBits(state, category);
  const threshold = 1 << (category - 1);
  if (bits >= threshold) return bits;
  return bits - (1 << category) + 1;
}

export function alignEntropy(state: EntropyState): void {
  const { data } = state;
  for (let unread = state.bitCount >> 3; unread > 0; unread--) {
    const stuffed =
      data[state.position - 1] === BYTE_STUFFED && data[state.position - 2] === MARKER_PREFIX;
    state.position -= stuffed ? 2 : 1;
    while (stuffed && data[state.position - 1] === MARKER_PREFIX) state.position -= 1;
  }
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

function failEntropy(state: EntropyState): never {
  const { data } = state;
  if (state.position >= data.length) throw new ImageError('El stream JPEG está truncado');
  let position = state.position + 1;
  while (data[position] === MARKER_PREFIX) position += 1;
  const next = data[position];
  if (next === undefined) throw new ImageError('El stream JPEG está truncado tras 0xFF');
  throw new ImageError(`Marcador inesperado 0x${next.toString(16)} dentro del scan JPEG`);
}
