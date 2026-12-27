import { alignToByte, type BitReader, createBitReader, readBits } from './bit-reader.ts';
import { type Bitmap, combineBitmap, createBitmap } from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { decodeMmr } from './jbig2-mmr.ts';
import {
  MAX_IMAGE_DIMENSION,
  MAX_JBIG2_SYMBOL_ARRAY,
  MAX_JBIG2_SYMBOLS,
  MAX_BITMAP_WIDTH,
} from './image-limits.ts';
import { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import {
  bitmapBytes,
  type Budget,
  LIST_ENTRY_BYTES,
  spendMemory,
  spendWork,
} from './jbig2-budget.ts';
import { type AdaptivePixel, decodeGeneric, genericContextSize } from './jbig2-generic.ts';
import {
  checkData,
  type HuffmanTable,
  readHuffman,
  requireHuffman,
  standardTable,
} from './jbig2-huffman.ts';
import { decodeInteger } from './jbig2-integers.ts';
import { REFINEMENT_CONTEXTS } from './jbig2-refinement.ts';
import { decodeText } from './jbig2-text.ts';
import {
  arithmeticTextCoding,
  createIntegerSet,
  huffmanTextCoding,
  type IntegerSet,
  type RefinementSetup,
  requireInteger,
  type TextCoding,
} from './jbig2-text-coding.ts';

export type SymbolContexts = {
  readonly generic: Uint8Array;
  readonly refinement: Uint8Array;
};

export type SymbolTables = {
  readonly height: HuffmanTable;
  readonly width: HuffmanTable;
  readonly size: HuffmanTable;
  readonly aggregates: HuffmanTable;
};

export type SymbolParameters = {
  readonly data: Uint8Array;
  readonly huffman: SymbolTables | undefined;
  readonly refinementAggregate: boolean;
  readonly template: number;
  readonly adaptive: readonly AdaptivePixel[];
  readonly refinementTemplate: number;
  readonly refinementAdaptive: readonly AdaptivePixel[];
  readonly exported: number;
  readonly added: number;
  readonly inputs: readonly Bitmap[];
  readonly contexts: SymbolContexts | undefined;
};

type Decoding = {
  readonly parameters: SymbolParameters;
  readonly budget: Budget;
  readonly contexts: SymbolContexts;
  readonly symbols: Bitmap[];
  readonly reader: BitReader;
  readonly arithmetic: ArithmeticDecoder | undefined;
  readonly integers: IntegerSet;
  readonly ids: Uint8Array;
  readonly codeLength: number;
  readonly refinement: RefinementSetup;
};

const SYMBOL_COST = 64;

export function decodeSymbolDictionary(
  parameters: SymbolParameters,
  budget: Budget,
): { readonly symbols: readonly Bitmap[]; readonly contexts: SymbolContexts } {
  const { added, inputs, huffman } = parameters;
  const total = inputs.length + added;
  if (added > MAX_JBIG2_SYMBOLS || total > MAX_JBIG2_SYMBOL_ARRAY) {
    throw new ImageError(`JBIG2: demasiados símbolos: ${total}`);
  }
  spendWork(budget, total * SYMBOL_COST);
  const contexts = {
    generic: new Uint8Array(genericContextSize(parameters.template)),
    refinement: new Uint8Array(REFINEMENT_CONTEXTS),
  };
  if (parameters.contexts !== undefined) {
    contexts.generic.set(parameters.contexts.generic.subarray(0, contexts.generic.length));
    contexts.refinement.set(parameters.contexts.refinement);
  }
  const length = total > 1 ? Math.ceil(Math.log2(total)) : 0;
  const codeLength = huffman === undefined ? length : Math.max(length, 1);
  const decoding: Decoding = {
    parameters,
    budget,
    contexts,
    symbols: [...inputs],
    reader: createBitReader(parameters.data),
    arithmetic: huffman === undefined ? new ArithmeticDecoder(parameters.data) : undefined,
    integers: createIntegerSet(),
    ids: new Uint8Array(parameters.refinementAggregate ? 1 << codeLength : 1),
    codeLength,
    refinement: {
      template: parameters.refinementTemplate,
      adaptive: parameters.refinementAdaptive,
      contexts: contexts.refinement,
      budget,
    },
  };
  decodeHeightClasses(decoding, total);
  return { symbols: exportSymbols(decoding, total), contexts };
}

function decodeHeightClasses(decoding: Decoding, total: number): void {
  const { parameters, symbols, budget } = decoding;
  const collective = parameters.huffman !== undefined && !parameters.refinementAggregate;
  let height = 0;
  while (symbols.length < total) {
    spendWork(budget, SYMBOL_COST);
    height += readHeightDelta(decoding);
    if (height < 0 || height > MAX_IMAGE_DIMENSION) {
      throw new ImageError(`JBIG2: altura de símbolo no válida: ${height}`);
    }
    let width = 0;
    const widths: number[] = [];
    for (;;) {
      const delta = readWidthDelta(decoding);
      if (delta === undefined) break;
      width += delta;
      if (width < 0 || width > MAX_IMAGE_DIMENSION) {
        throw new ImageError(`JBIG2: anchura de símbolo no válida: ${width}`);
      }
      if (symbols.length + widths.length >= total) {
        throw new ImageError('JBIG2: el diccionario define más símbolos de los declarados');
      }
      spendWork(budget, SYMBOL_COST);
      if (collective) widths.push(width);
      else {
        spendMemory(budget, bitmapBytes(width, height));
        symbols.push(decodeSymbol(decoding, width, height));
      }
    }
    if (collective) splitCollective(decoding, widths, height);
  }
}

function readHeightDelta({ parameters, reader, arithmetic, integers }: Decoding): number {
  if (arithmetic !== undefined) return requireInteger(arithmetic, integers.height);
  return requireHuffman(reader, parameters.huffman?.height ?? standardTable(4));
}

function readWidthDelta({ parameters, reader, arithmetic, integers }: Decoding) {
  if (arithmetic !== undefined) return decodeInteger(arithmetic, integers.width);
  return readHuffman(reader, parameters.huffman?.width ?? standardTable(2));
}

function decodeSymbol(decoding: Decoding, width: number, height: number): Bitmap {
  const { parameters, arithmetic, contexts, budget, reader, integers } = decoding;
  if (!parameters.refinementAggregate) {
    if (arithmetic === undefined) throw new ImageError('JBIG2: diccionario sin codificación');
    return decodeGeneric(
      arithmetic,
      contexts.generic,
      {
        width,
        height,
        template: parameters.template,
        extended: false,
        typical: false,
        adaptive: parameters.adaptive,
      },
      budget,
    );
  }
  const instances =
    arithmetic === undefined
      ? requireHuffman(reader, parameters.huffman?.aggregates ?? standardTable(1))
      : requireInteger(arithmetic, integers.aggregates);
  const coding = textCoding(decoding);
  if (instances === 1) return coding.singleRefinement(decoding.symbols, width, height);
  if (instances < 1) throw new ImageError('JBIG2: número de instancias agregadas no válido');
  return decodeText(
    coding,
    {
      width,
      height,
      instances,
      logStrips: 0,
      corner: 1,
      transposed: false,
      offset: 0,
      defaultPixel: 0,
      operator: 'or',
      symbols: decoding.symbols,
    },
    budget,
  );
}

function textCoding(decoding: Decoding): TextCoding {
  const { arithmetic, reader, integers, ids, codeLength, refinement } = decoding;
  if (arithmetic !== undefined) {
    return arithmeticTextCoding({
      decoder: arithmetic,
      integers,
      ids,
      codeLength,
      refine: true,
      refinement,
    });
  }
  return huffmanTextCoding({
    reader,
    tables: {
      first: standardTable(6),
      next: standardTable(8),
      strip: standardTable(11),
      widthDelta: standardTable(15),
      heightDelta: standardTable(15),
      x: standardTable(15),
      y: standardTable(15),
      size: standardTable(1),
    },
    symbolId: () => {
      checkData(reader);
      return readBits(reader, codeLength);
    },
    refine: true,
    refinement,
  });
}

function splitCollective(decoding: Decoding, widths: readonly number[], height: number): void {
  const { parameters, reader, symbols, budget } = decoding;
  const total = widths.reduce((sum, width) => sum + width, 0);
  const size = requireHuffman(reader, parameters.huffman?.size ?? standardTable(1));
  alignToByte(reader);
  const start = reader.position / 8;
  const bytes = size === 0 ? Math.ceil(total / 8) * height : size;
  if (size < 0 || start + bytes > reader.data.length || total > MAX_BITMAP_WIDTH) {
    throw new ImageError('JBIG2: mapa de bits colectivo truncado o demasiado grande');
  }
  const data = reader.data.subarray(start, start + bytes);
  reader.position = (start + bytes) * 8;
  const collective =
    size === 0 || total === 0
      ? { width: total, height, stride: Math.ceil(total / 8), data }
      : decodeMmr(data, total, height, budget);
  let left = 0;
  for (const width of widths) {
    spendWork(budget, width * height + SYMBOL_COST);
    spendMemory(budget, bitmapBytes(width, height));
    const symbol = createBitmap(width, height);
    combineBitmap(symbol, collective, -left, 0, 'replace');
    symbols.push(symbol);
    left += width;
  }
}

function exportSymbols(decoding: Decoding, total: number): readonly Bitmap[] {
  const { parameters, reader, arithmetic, integers, symbols, budget } = decoding;
  const exported: Bitmap[] = [];
  let index = 0;
  let flag = false;
  let emptyRuns = 0;
  while (index < total) {
    const run =
      arithmetic === undefined
        ? requireHuffman(reader, standardTable(1))
        : requireInteger(arithmetic, integers.exports);
    emptyRuns = run === 0 ? emptyRuns + 1 : 0;
    if (run < 0 || index + run > total || emptyRuns > 1) {
      throw new ImageError('JBIG2: lista de símbolos exportados no válida');
    }
    if (flag) {
      spendWork(budget, run * SYMBOL_COST);
      spendMemory(budget, run * LIST_ENTRY_BYTES);
      for (const symbol of symbols.slice(index, index + run)) exported.push(symbol);
    }
    index += run;
    flag = !flag;
  }
  if (exported.length !== parameters.exported) {
    throw new ImageError('JBIG2: el número de símbolos exportados no coincide');
  }
  return exported;
}
