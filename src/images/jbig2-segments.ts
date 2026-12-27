import { ImageError } from './image-error.ts';
import { MAX_JBIG2_REFERRED_SEGMENTS } from './image-limits.ts';

export type Segment = {
  readonly number: number;
  readonly type: number;
  readonly references: readonly number[];
  readonly data: Uint8Array;
  readonly truncated: boolean;
  readonly unknownLength: boolean;
};

export type ByteCursor = {
  u8(): number;
  i8(): number;
  u16(): number;
  u32(): number;
  i32(): number;
  rest(): Uint8Array;
};

const UNKNOWN_LENGTH = 0xffffffff;
const IMMEDIATE_GENERIC = new Set([38, 39]);
const GENERIC_FLAGS_OFFSET = 17;
const ROW_COUNT_BYTES = 4;
const NOMINAL_AT_BYTES = 8;
const EXTENDED_AT_BYTES = 24;
const SHORT_AT_BYTES = 2;

export function createByteCursor(data: Uint8Array): ByteCursor {
  let position = 0;
  const u8 = (): number => {
    const value = data[position];
    if (value === undefined) throw new ImageError('JBIG2: datos truncados');
    position += 1;
    return value;
  };
  const u16 = () => u8() * 0x100 + u8();
  const u32 = () => u16() * 0x10000 + u16();
  return {
    u8,
    u16,
    u32,
    i8: () => (u8() << 24) >> 24,
    i32: () => u32() | 0,
    rest: () => data.subarray(position),
  };
}

export function readSegment(data: Uint8Array): { segment: Segment; size: number } {
  const cursor = createByteCursor(data);
  const number = cursor.u32();
  const flags = cursor.u8();
  let count = cursor.u8() >> 5;
  if (count === 7) {
    count = (cursor.u8() * 0x10000 + cursor.u16()) >>> 0;
    if (count > MAX_JBIG2_REFERRED_SEGMENTS) {
      throw new ImageError(`JBIG2: el segmento ${number} remite a demasiados segmentos`);
    }
    for (let index = 0; index < Math.ceil((count + 1) / 8); index++) cursor.u8();
  }
  const references: number[] = [];
  for (let index = 0; index < count; index++) {
    if (number <= 256) references.push(cursor.u8());
    else references.push(number <= 65_536 ? cursor.u16() : cursor.u32());
  }
  if ((flags & 0x40) !== 0) cursor.u32();
  else cursor.u8();
  const declared = cursor.u32();
  const type = flags & 0x3f;
  const rest = cursor.rest();
  const unknown = declared === UNKNOWN_LENGTH && IMMEDIATE_GENERIC.has(type);
  const length = unknown ? unknownLength(rest) : declared;
  const body = rest.subarray(0, length);
  const truncated = body.length < length;
  const segment = { number, type, references, data: body, truncated, unknownLength: unknown };
  return { segment, size: data.length - rest.length + body.length };
}

function unknownLength(data: Uint8Array): number {
  const flags = data[GENERIC_FLAGS_OFFSET] ?? 0;
  const mmr = (flags & 1) === 1;
  const start = GENERIC_FLAGS_OFFSET + 1 + adaptiveBytes(flags);
  const [first, second] = mmr ? [0x00, 0x00] : [0xff, 0xac];
  let marker = data.indexOf(first ?? 0, start);
  while (marker >= 0 && data[marker + 1] !== second) marker = data.indexOf(first ?? 0, marker + 1);
  return marker < 0 ? data.length + 1 : marker + 2 + ROW_COUNT_BYTES;
}

function adaptiveBytes(flags: number): number {
  if ((flags & 1) === 1) return 0;
  if (((flags >> 1) & 3) !== 0) return SHORT_AT_BYTES;
  return (flags & 16) !== 0 ? EXTENDED_AT_BYTES : NOMINAL_AT_BYTES;
}
