const INITIAL_CAPACITY = 64;

export class Int32List {
  private values = new Int32Array(INITIAL_CAPACITY);
  private count = 0;

  get length(): number {
    return this.count;
  }

  push(value: number): void {
    if (this.count === this.values.length) {
      const grown = new Int32Array(this.values.length * 2);
      grown.set(this.values);
      this.values = grown;
    }
    this.values[this.count] = value;
    this.count += 1;
  }

  pop(): number | undefined {
    if (this.count === 0) return undefined;
    this.count -= 1;
    return this.values[this.count];
  }

  at(index: number): number | undefined {
    return index < this.count ? this.values[index] : undefined;
  }
}
