import { FontError } from './font-error.ts';

const F2DOT14_SCALE = 16384;
const BYTE_SIGN = 0x80;
const BYTE_MODULUS = 0x100;

export class ByteReader {
  private readonly view: DataView;
  private position = 0;

  constructor(
    private readonly data: Uint8Array,
    position = 0,
  ) {
    this.view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    this.seek(position);
  }

  get length(): number {
    return this.data.length;
  }

  get offset(): number {
    return this.position;
  }

  checkRange(offset: number, size: number): void {
    if (
      !Number.isInteger(offset) ||
      !Number.isInteger(size) ||
      offset < 0 ||
      size < 0 ||
      offset + size > this.data.length
    ) {
      throw new FontError(
        `Lectura fuera de los límites de la tabla (desplazamiento ${offset}, tamaño ${size}, longitud ${this.data.length})`,
      );
    }
  }

  seek(offset: number): void {
    this.checkRange(offset, 0);
    this.position = offset;
  }

  skip(count: number): void {
    this.checkRange(this.position, count);
    this.position += count;
  }

  private advance(size: number): number {
    this.checkRange(this.position, size);
    const start = this.position;
    this.position += size;
    return start;
  }

  u8(): number {
    return this.u8At(this.advance(1));
  }

  i8(): number {
    const value = this.u8();
    return value >= BYTE_SIGN ? value - BYTE_MODULUS : value;
  }

  u16(): number {
    return this.u16At(this.advance(2));
  }

  i16(): number {
    return this.i16At(this.advance(2));
  }

  u32(): number {
    return this.u32At(this.advance(4));
  }

  f2dot14(): number {
    return this.i16() / F2DOT14_SCALE;
  }

  u8At(offset: number): number {
    this.checkRange(offset, 1);
    return this.view.getUint8(offset);
  }

  u16At(offset: number): number {
    this.checkRange(offset, 2);
    return this.view.getUint16(offset, false);
  }

  i16At(offset: number): number {
    this.checkRange(offset, 2);
    return this.view.getInt16(offset, false);
  }

  u32At(offset: number): number {
    this.checkRange(offset, 4);
    return this.view.getUint32(offset, false);
  }
}
