import { alignToByte, type BitReader, readBit, readBits } from './bit-reader.ts';
import type { Bitmap } from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { MAX_IMAGE_DIMENSION } from './image-limits.ts';
import { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import type { Budget } from './jbig2-budget.ts';
import type { AdaptivePixel } from './jbig2-generic.ts';
import {
  checkData,
  type HuffmanTable,
  readHuffman,
  requireHuffman,
  standardTable,
} from './jbig2-huffman.ts';
import {
  createIntegerContexts,
  decodeInteger,
  decodeSymbolId,
  type IntegerContexts,
} from './jbig2-integers.ts';
import { decodeRefinement } from './jbig2-refinement.ts';

export type RefinementSetup = {
  readonly template: number;
  readonly adaptive: readonly AdaptivePixel[];
  readonly contexts: Uint8Array;
  readonly budget: Budget;
};

export type TextCoding = {
  stripDelta(): number;
  firstS(): number;
  deltaS(): number | undefined;
  currentT(logStrips: number): number;
  symbolId(): number;
  instanceBitmap(symbol: Bitmap): Bitmap;
  singleRefinement(symbols: readonly Bitmap[], width: number, height: number): Bitmap;
};

export type IntegerSet = Readonly<
  Record<
    | 'height'
    | 'width'
    | 'aggregates'
    | 'exports'
    | 'strip'
    | 'first'
    | 'next'
    | 'offset'
    | 'refine'
    | 'widthDelta'
    | 'heightDelta'
    | 'x'
    | 'y',
    IntegerContexts
  >
>;

export function createIntegerSet(): IntegerSet {
  return {
    height: createIntegerContexts(),
    width: createIntegerContexts(),
    aggregates: createIntegerContexts(),
    exports: createIntegerContexts(),
    strip: createIntegerContexts(),
    first: createIntegerContexts(),
    next: createIntegerContexts(),
    offset: createIntegerContexts(),
    refine: createIntegerContexts(),
    widthDelta: createIntegerContexts(),
    heightDelta: createIntegerContexts(),
    x: createIntegerContexts(),
    y: createIntegerContexts(),
  };
}

export function requireInteger(decoder: ArithmeticDecoder, contexts: IntegerContexts): number {
  const value = decodeInteger(decoder, contexts);
  if (value === undefined) throw new ImageError('JBIG2: valor fuera de banda inesperado');
  return value;
}

function symbolAt(symbols: readonly Bitmap[], id: number): Bitmap {
  const symbol = symbols[id];
  if (symbol === undefined) throw new ImageError(`JBIG2: no existe el símbolo ${id}`);
  return symbol;
}

function refinedSize(symbol: Bitmap, deltaWidth: number, deltaHeight: number) {
  const width = symbol.width + deltaWidth;
  const height = symbol.height + deltaHeight;
  if (width < 0 || height < 0 || width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new ImageError('JBIG2: tamaño de símbolo refinado no válido');
  }
  return { width, height };
}

export type ArithmeticTextOptions = {
  readonly decoder: ArithmeticDecoder;
  readonly integers: IntegerSet;
  readonly ids: Uint8Array;
  readonly codeLength: number;
  readonly refine: boolean;
  readonly refinement: RefinementSetup;
};

export function arithmeticTextCoding(options: ArithmeticTextOptions): TextCoding {
  const { decoder, integers, ids, codeLength, refinement } = options;
  const symbolId = () => decodeSymbolId(decoder, ids, codeLength);
  const refined = (
    reference: Bitmap,
    width: number,
    height: number,
    offsetX: number,
    offsetY: number,
  ): Bitmap =>
    decodeRefinement(
      decoder,
      refinement.contexts,
      {
        width,
        height,
        template: refinement.template,
        typical: false,
        adaptive: refinement.adaptive,
        reference,
        offsetX,
        offsetY,
      },
      refinement.budget,
    );
  return {
    stripDelta: () => requireInteger(decoder, integers.strip),
    firstS: () => requireInteger(decoder, integers.first),
    deltaS: () => decodeInteger(decoder, integers.next),
    currentT: (logStrips) => (logStrips === 0 ? 0 : requireInteger(decoder, integers.offset)),
    symbolId,
    instanceBitmap(symbol) {
      if (!options.refine || requireInteger(decoder, integers.refine) === 0) return symbol;
      const deltaWidth = requireInteger(decoder, integers.widthDelta);
      const deltaHeight = requireInteger(decoder, integers.heightDelta);
      const x = requireInteger(decoder, integers.x);
      const y = requireInteger(decoder, integers.y);
      const { width, height } = refinedSize(symbol, deltaWidth, deltaHeight);
      return refined(symbol, width, height, (deltaWidth >> 1) + x, (deltaHeight >> 1) + y);
    },
    singleRefinement(symbols, width, height) {
      const reference = symbolAt(symbols, symbolId());
      const x = requireInteger(decoder, integers.x);
      const y = requireInteger(decoder, integers.y);
      return refined(reference, width, height, x, y);
    },
  };
}

export type HuffmanTextTables = {
  readonly first: HuffmanTable;
  readonly next: HuffmanTable;
  readonly strip: HuffmanTable;
  readonly widthDelta: HuffmanTable;
  readonly heightDelta: HuffmanTable;
  readonly x: HuffmanTable;
  readonly y: HuffmanTable;
  readonly size: HuffmanTable;
};

export type HuffmanTextOptions = {
  readonly reader: BitReader;
  readonly tables: HuffmanTextTables;
  readonly symbolId: () => number;
  readonly refine: boolean;
  readonly refinement: RefinementSetup;
};

export function huffmanTextCoding(options: HuffmanTextOptions): TextCoding {
  const { reader, tables, symbolId, refinement } = options;
  const refined = (
    reference: Bitmap,
    width: number,
    height: number,
    offsetX: number,
    offsetY: number,
  ): Bitmap => {
    const size = requireHuffman(reader, tables.size);
    alignToByte(reader);
    const start = reader.position / 8;
    if (size < 0 || start + size > reader.data.length) {
      throw new ImageError('JBIG2: datos de refinamiento truncados');
    }
    const decoder = new ArithmeticDecoder(reader.data.subarray(start, start + size));
    const bitmap = decodeRefinement(
      decoder,
      refinement.contexts,
      {
        width,
        height,
        template: refinement.template,
        typical: false,
        adaptive: refinement.adaptive,
        reference,
        offsetX,
        offsetY,
      },
      refinement.budget,
    );
    reader.position = (start + size) * 8;
    return bitmap;
  };
  return {
    stripDelta: () => requireHuffman(reader, tables.strip),
    firstS: () => requireHuffman(reader, tables.first),
    deltaS: () => readHuffman(reader, tables.next),
    currentT(logStrips) {
      checkData(reader);
      return readBits(reader, logStrips);
    },
    symbolId,
    instanceBitmap(symbol) {
      if (!options.refine) return symbol;
      checkData(reader);
      if (readBit(reader) === 0) return symbol;
      const deltaWidth = requireHuffman(reader, tables.widthDelta);
      const deltaHeight = requireHuffman(reader, tables.heightDelta);
      const x = requireHuffman(reader, tables.x);
      const y = requireHuffman(reader, tables.y);
      const { width, height } = refinedSize(symbol, deltaWidth, deltaHeight);
      return refined(symbol, width, height, (deltaWidth >> 1) + x, (deltaHeight >> 1) + y);
    },
    singleRefinement(symbols, width, height) {
      const reference = symbolAt(symbols, symbolId());
      const x = requireHuffman(reader, standardTable(15));
      const y = requireHuffman(reader, standardTable(15));
      return refined(reference, width, height, x, y);
    },
  };
}
