import { WasmError } from './wasm-error.ts';

const INITIAL_BYTES = 1024;
const FLOAT_BYTES = 8;
const PAYLOAD_BITS = 7;
const PAYLOAD_MASK = 0x7f;
const CONTINUATION = 0x80;
const SIGN_BIT = 0x40;
const MINIMUM_SIGNED = -(2 ** 31);
const MAXIMUM_SIGNED = 2 ** 31 - 1;
const MAXIMUM_UNSIGNED = 2 ** 32 - 1;

export class ByteWriter {
  private buffer: Uint8Array<ArrayBuffer>;
  private length = 0;

  constructor(private readonly maximumBytes: number) {
    this.buffer = new Uint8Array(Math.min(INITIAL_BYTES, maximumBytes));
  }

  byte(value: number): void {
    this.reserve(1);
    this.buffer[this.length] = value;
    this.length++;
  }

  append(bytes: Uint8Array): void {
    this.reserve(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  unsigned(value: number): void {
    requireInteger(value, 0, MAXIMUM_UNSIGNED);
    let rest = value >>> 0;
    while (rest > PAYLOAD_MASK) {
      this.byte((rest & PAYLOAD_MASK) | CONTINUATION);
      rest >>>= PAYLOAD_BITS;
    }
    this.byte(rest);
  }

  signed(value: number): void {
    requireInteger(value, MINIMUM_SIGNED, MAXIMUM_SIGNED);
    let rest = value | 0;
    while (true) {
      const low = rest & PAYLOAD_MASK;
      rest >>= PAYLOAD_BITS;
      const done = (rest === 0 && !(low & SIGN_BIT)) || (rest === -1 && (low & SIGN_BIT) !== 0);
      if (done) {
        this.byte(low);
        return;
      }
      this.byte(low | CONTINUATION);
    }
  }

  float64(value: number): void {
    this.reserve(FLOAT_BYTES);
    new DataView(this.buffer.buffer).setFloat64(this.length, value, true);
    this.length += FLOAT_BYTES;
  }

  finish(): Uint8Array<ArrayBuffer> {
    return this.buffer.slice(0, this.length);
  }

  private reserve(extra: number): void {
    const needed = this.length + extra;
    if (needed <= this.buffer.length) return;
    if (needed > this.maximumBytes) {
      throw new WasmError(`El código ensamblado supera el tope de ${this.maximumBytes} bytes`);
    }
    const grown = new Uint8Array(
      Math.min(this.maximumBytes, Math.max(needed, this.buffer.length * 2)),
    );
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
  }
}

function requireInteger(value: number, minimum: number, maximum: number): void {
  if (Number.isInteger(value) && value >= minimum && value <= maximum) return;
  throw new WasmError(`${value} no es un entero entre ${minimum} y ${maximum}`);
}
