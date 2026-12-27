import { FilterLimitError } from './filter-error.ts';

const MIN_CAPACITY = 256;

export class OutputBuffer {
  private bytes: Uint8Array;
  private used = 0;

  constructor(
    private readonly filterName: string,
    private readonly maxBytes: number,
    expectedBytes: number,
  ) {
    this.bytes = new Uint8Array(Math.min(maxBytes, Math.max(MIN_CAPACITY, expectedBytes)));
  }

  get length(): number {
    return this.used;
  }

  push(byte: number): void {
    this.reserve(1);
    this.bytes[this.used] = byte;
    this.used += 1;
  }

  pushWord(word: number, count: number): void {
    this.reserve(count);
    for (let index = 0; index < count; index++) {
      this.bytes[this.used + index] = word >>> (24 - index * 8);
    }
    this.used += count;
  }

  repeat(byte: number, count: number): void {
    this.reserve(count);
    this.bytes.fill(byte, this.used, this.used + count);
    this.used += count;
  }

  append(source: Uint8Array): void {
    this.reserve(source.length);
    this.bytes.set(source, this.used);
    this.used += source.length;
  }

  repeatFrom(start: number, count: number): void {
    this.reserve(count);
    const bytes = this.bytes;
    for (let index = 0; index < count; index++) {
      bytes[this.used + index] = bytes[start + index] ?? 0;
    }
    this.used += count;
  }

  finish(): Uint8Array {
    return this.bytes.subarray(0, this.used);
  }

  private reserve(count: number): void {
    const needed = this.used + count;
    if (needed > this.maxBytes) {
      throw new FilterLimitError(
        `La salida de ${this.filterName} supera el tope de ${this.maxBytes} bytes`,
      );
    }
    if (needed <= this.bytes.length) return;
    const grown = new Uint8Array(Math.min(this.maxBytes, Math.max(needed, this.bytes.length * 2)));
    grown.set(this.bytes.subarray(0, this.used));
    this.bytes = grown;
  }
}
