import {
  BitReader,
  type BlockTables,
  BrokenDeflate,
  Meter,
  readBlockTables,
  readCompressedBlock,
  readStoredBlock,
  readZlibBody,
} from './inflate-partial.ts';
import type { ByteSource } from './predictor-rows.ts';

const HISTORY_BYTES = 32 * 1024;
const PAUSE_AT_BYTES = HISTORY_BYTES + 256 * 1024;
const LARGEST_STEP_BYTES = 64 * 1024;

class SlidingWindow {
  private readonly bytes = new Uint8Array(PAUSE_AT_BYTES + LARGEST_STEP_BYTES);
  length = 0;

  push(byte: number): void {
    this.bytes[this.length] = byte;
    this.length += 1;
  }

  append(source: Uint8Array): void {
    this.bytes.set(source, this.length);
    this.length += source.length;
  }

  repeatFrom(start: number, count: number): void {
    const { bytes, length } = this;
    for (let index = 0; index < count; index++) {
      bytes[length + index] = bytes[start + index] ?? 0;
    }
    this.length += count;
  }

  slide(): void {
    if (this.length <= HISTORY_BYTES) return;
    this.bytes.copyWithin(0, this.length - HISTORY_BYTES, this.length);
    this.length = HISTORY_BYTES;
  }

  since(start: number): Uint8Array {
    return this.bytes.subarray(start, this.length);
  }
}

export type InflateChunks = ByteSource & {
  damaged(): boolean;
};

export function createInflateChunks(data: Uint8Array, pace: () => void): InflateChunks {
  const window = new SlidingWindow();
  const meter = new Meter(() => pace());
  let reader: BitReader | undefined;
  let tables: BlockTables | undefined;
  let final = false;
  let ended = false;
  let taken = 0;
  let broken = false;

  const readBlock = (input: BitReader) => {
    if (tables === undefined) {
      if (input.exhausted) {
        ended = true;
        return;
      }
      final = input.read(1) === 1;
      tables = readBlockTables(input, input.read(2), meter);
      if (tables === undefined) readStoredBlock(input, window);
    }
    if (tables !== undefined) {
      if (!readCompressedBlock(input, window, tables, meter, PAUSE_AT_BYTES)) return;
      tables = undefined;
    }
    meter.consume(input.position, 1);
    ended = final;
  };

  const decode = () => {
    pace();
    window.slide();
    taken = window.length;
    try {
      reader ??= new BitReader(readZlibBody(data));
      while (!ended && window.length < PAUSE_AT_BYTES) readBlock(reader);
    } catch (error) {
      if (!(error instanceof BrokenDeflate)) throw error;
      ended = true;
      broken = true;
    }
  };

  return {
    damaged: () => broken,
    read(target: Uint8Array): number {
      let written = 0;
      while (written < target.length) {
        if (taken === window.length) {
          if (ended) break;
          decode();
          continue;
        }
        const part = window.since(taken).subarray(0, target.length - written);
        target.set(part, written);
        written += part.length;
        taken += part.length;
      }
      return written;
    },
  };
}
