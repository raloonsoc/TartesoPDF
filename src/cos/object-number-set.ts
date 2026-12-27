import { MAX_OBJECT_NUMBER } from './xref-section.ts';

const BITS_PER_BYTE = 8;

export class ObjectNumberSet {
  private readonly bits = new Uint8Array(Math.ceil((MAX_OBJECT_NUMBER + 1) / BITS_PER_BYTE));

  has(number: number): boolean {
    return ((this.bits[Math.floor(number / BITS_PER_BYTE)] ?? 0) & maskOf(number)) !== 0;
  }

  add(number: number): void {
    const index = Math.floor(number / BITS_PER_BYTE);
    this.bits[index] = (this.bits[index] ?? 0) | maskOf(number);
  }

  delete(number: number): void {
    const index = Math.floor(number / BITS_PER_BYTE);
    this.bits[index] = (this.bits[index] ?? 0) & ~maskOf(number);
  }
}

function maskOf(number: number): number {
  return 1 << (number % BITS_PER_BYTE);
}
