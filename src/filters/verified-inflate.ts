import { createInflateChunks } from './inflate-chunks.ts';
import { type CompressedInput, openInflateStream } from './inflate-stream.ts';
import type { ByteSource } from './predictor-rows.ts';

const ADLER_BASE = 65521;
const TAIL_BYTES = 1024;
const SEARCH_BYTES = 256 * 1024 + TAIL_BYTES;
const SKIP_BYTES = 64 * 1024;
const FLUSH_MARKER = [0x00, 0x00, 0xff, 0xff];
const DAMAGED = 'El stream Flate está truncado o dañado';

export type VerifiedInflate = ByteSource & {
  close(): void;
  fault(): string | undefined;
};

export function openVerifiedInflate(input: CompressedInput, pace: () => void): VerifiedInflate {
  const tail = new Uint8Array(TAIL_BYTES);
  let kept = 0;
  const inflate = openInflateStream(
    {
      whole: () => input.whole(),
      read(target) {
        const length = input.read(target);
        const added = Math.min(length, TAIL_BYTES);
        const old = Math.min(kept, TAIL_BYTES - added);
        tail.copyWithin(0, kept - old, kept);
        tail.set(target.subarray(length - added, length), old);
        kept = old + added;
        return length;
      },
    },
    pace,
  );
  let checksum = 1;
  let delivered = 0;
  let checked = false;
  let fault: string | undefined;
  let salvage: ByteSource | undefined;

  const salvaged = (data: Uint8Array): ByteSource => {
    const source = createInflateChunks(data, pace);
    const skipped = new Uint8Array(Math.min(SKIP_BYTES, delivered));
    for (let left = delivered; left > 0; ) {
      pace();
      const length = source.read(skipped.subarray(0, left));
      if (length === 0) break;
      left -= length;
    }
    return source;
  };

  return {
    fault: () => fault,
    close: () => inflate.close(),
    read(target) {
      if (salvage !== undefined) return salvage.read(target);
      const length = inflate.read(target);
      if (length > 0) {
        checksum = combine(checksum, Bun.hash.adler32(target.subarray(0, length)), length);
        delivered += length;
        return length;
      }
      if (checked) return 0;
      checked = true;
      if (endsWell(tail.subarray(0, kept), checksum)) return 0;
      const data = input.whole();
      if (endsWell(data.subarray(Math.max(0, data.length - SEARCH_BYTES)), checksum)) return 0;
      fault = DAMAGED;
      salvage = salvaged(data);
      return salvage.read(target);
    },
  };
}

function combine(first: number, second: number, length: number): number {
  const rest = length % ADLER_BASE;
  const low = first & 0xffff;
  const sum = (low + (second & 0xffff) + ADLER_BASE - 1) % ADLER_BASE;
  const high =
    (((rest * low) % ADLER_BASE) + (first >>> 16) + (second >>> 16) + ADLER_BASE - rest) %
    ADLER_BASE;
  return (high * 0x10000 + sum) >>> 0;
}

function endsWell(data: Uint8Array, checksum: number): boolean {
  let end = data.length;
  while (end > 0 && (data[end - 1] === 0x0a || data[end - 1] === 0x0d || data[end - 1] === 0x20)) {
    end--;
  }
  if (FLUSH_MARKER.every((byte, index) => data[end - FLUSH_MARKER.length + index] === byte)) {
    return true;
  }
  for (let at = data.length - 4; at >= 0; at--) {
    const found =
      (((data[at] ?? 0) << 24) |
        ((data[at + 1] ?? 0) << 16) |
        ((data[at + 2] ?? 0) << 8) |
        (data[at + 3] ?? 0)) >>>
      0;
    if (found === checksum) return true;
  }
  return false;
}
