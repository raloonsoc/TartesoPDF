import { Lexer } from './lexer.ts';
import { PdfError } from './pdf-error.ts';

const BLOCK_BYTES = 4 * 1024;
const WINDOW_BYTES = 4 * 1024;
const WINDOW_GROWTH = 8;
const LOOKBEHIND_BYTES = 2048;
const LOOKAHEAD_BYTES = 64;

export type FileReader = {
  readonly length: number;
  read(target: Uint8Array, position: number): number;
};

export type FileLayout = {
  readonly blockBytes: number;
  readonly windowBytes: number;
};

const DEFAULT_LAYOUT: FileLayout = { blockBytes: BLOCK_BYTES, windowBytes: WINDOW_BYTES };

type Pending = {
  readonly reader: FileReader;
  readonly present: Uint8Array;
  missing: number;
};

export class FileBytes {
  readonly length: number;

  private constructor(
    private readonly bytes: Uint8Array,
    private pending: Pending | undefined,
    private readonly layout: FileLayout,
  ) {
    this.length = bytes.length;
  }

  static whole(bytes: Uint8Array): FileBytes {
    return new FileBytes(bytes, undefined, DEFAULT_LAYOUT);
  }

  static onDemand(reader: FileReader, layout: FileLayout = DEFAULT_LAYOUT): FileBytes {
    const blocks = Math.ceil(reader.length / layout.blockBytes);
    const pending = { reader, present: new Uint8Array(blocks), missing: blocks };
    return new FileBytes(new Uint8Array(reader.length), pending, layout);
  }

  all(): Uint8Array {
    return this.upTo(0, this.length);
  }

  upTo(start: number, end: number): Uint8Array {
    const limit = Math.min(end, this.length);
    if (this.pending === undefined) return this.bytes;
    this.load(this.pending, Math.max(0, start), limit);
    return limit === this.length ? this.bytes : this.bytes.subarray(0, limit);
  }

  parseAt<Value>(offset: number, parse: (lexer: Lexer) => Value, windows = 1): Value {
    let window = this.layout.windowBytes * windows;
    for (;;) {
      const bytes = this.upTo(offset - LOOKBEHIND_BYTES, offset + window);
      const lexer = new Lexer(bytes, offset);
      const sawEnough = () =>
        bytes.length === this.length || lexer.furthest + LOOKAHEAD_BYTES <= bytes.length;
      try {
        const value = parse(lexer);
        if (sawEnough()) return value;
      } catch (error) {
        if (sawEnough()) throw error;
      }
      window *= WINDOW_GROWTH;
    }
  }

  private load(pending: Pending, start: number, end: number): void {
    const { blockBytes } = this.layout;
    const { present } = pending;
    const lastBlock = Math.ceil(end / blockBytes);
    let block = Math.floor(start / blockBytes);
    while (block < lastBlock) {
      if (present[block] === 1) {
        block += 1;
        continue;
      }
      const first = block;
      while (block < lastBlock && present[block] === 0) block += 1;
      this.fill(pending.reader, first * blockBytes, Math.min(block * blockBytes, this.length));
      present.fill(1, first, block);
      pending.missing -= block - first;
    }
    if (pending.missing === 0) this.pending = undefined;
  }

  private fill(reader: FileReader, start: number, end: number): void {
    let position = start;
    while (position < end) {
      const length = readPart(reader, this.bytes.subarray(position, end), position);
      if (length <= 0) throw new PdfError('El fichero ha encogido mientras se leía', position);
      position += length;
    }
  }
}

function readPart(reader: FileReader, target: Uint8Array, position: number): number {
  try {
    return reader.read(target, position);
  } catch (error) {
    throw new PdfError('No se pudo leer un trozo del fichero', position, { cause: error });
  }
}
