const CODE_LENGTH_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const END_OF_BLOCK = 256;

export class DeflateWriter {
  private readonly bytes: number[] = [0x78, 0x9c];
  private bit = 0;

  write(value: number, count: number): this {
    for (let index = 0; index < count; index += 1) {
      if (this.bit === 0) this.bytes.push(0);
      const last = this.bytes.length - 1;
      this.bytes[last] = (this.bytes[last] ?? 0) | (((value >>> index) & 1) << this.bit);
      this.bit = (this.bit + 1) & 7;
    }
    return this;
  }

  emptyFixedBlock(): this {
    return this.write(0, 1).write(1, 2).write(0, 7);
  }

  emptyDynamicBlock(literals: readonly number[], distances: readonly number[]): this {
    this.write(0, 1).write(2, 2);
    this.write(literals.length - 257, 5)
      .write(distances.length - 1, 5)
      .write(15, 4);
    for (const symbol of CODE_LENGTH_ORDER) this.write(symbol < 16 ? 4 : 0, 3);
    for (const length of [...literals, ...distances]) this.code(length, 4);
    const [code, length] = canonicalCode(literals, END_OF_BLOCK);
    return this.code(code, length);
  }

  flush(): Uint8Array {
    this.write(0, 3);
    this.bit = 0;
    this.bytes.push(0, 0, 0xff, 0xff);
    return Uint8Array.from(this.bytes);
  }

  private code(value: number, length: number): this {
    for (let index = length - 1; index >= 0; index -= 1) this.write((value >>> index) & 1, 1);
    return this;
  }
}

function canonicalCode(lengths: readonly number[], symbol: number): [number, number] {
  const wanted = lengths[symbol] ?? 0;
  let code = 0;
  for (let length = 1; length <= wanted; length += 1) {
    const shorter = length > 1 ? lengths.filter((item) => item === length - 1).length : 0;
    code = (code + shorter) << 1;
  }
  return [code + lengths.slice(0, symbol).filter((item) => item === wanted).length, wanted];
}
