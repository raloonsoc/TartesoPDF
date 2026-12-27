export class RawBits {
  private position = 0;
  private buffer = 0;
  private count = 0;
  private last = 0;

  constructor(private readonly data: Uint8Array) {}

  read(): number {
    if (this.count === 0) {
      const byte = this.data[this.position] ?? 0xff;
      this.position += 1;
      this.count = this.last === 0xff ? 7 : 8;
      this.buffer = byte;
      this.last = byte;
    }
    this.count -= 1;
    return (this.buffer >> this.count) & 1;
  }
}
