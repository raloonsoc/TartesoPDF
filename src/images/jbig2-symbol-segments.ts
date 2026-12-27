import { alignToByte, type BitReader, createBitReader, readBits } from './bit-reader.ts';
import type { Bitmap } from './bitmap.ts';
import { ImageError } from './image-error.ts';
import { MAX_JBIG2_SYMBOL_ARRAY } from './image-limits.ts';
import { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import {
  type Budget,
  HUFFMAN_LINE_BYTES,
  HUFFMAN_LINE_WORK,
  requireMemory,
  spendMemory,
  spendWork,
} from './jbig2-budget.ts';
import { genericContextSize } from './jbig2-generic.ts';
import {
  buildHuffmanTable,
  checkData,
  type HuffmanLine,
  type HuffmanTable,
  requireHuffman,
  standardTable,
} from './jbig2-huffman.ts';
import { REFINEMENT_CONTEXTS } from './jbig2-refinement.ts';
import { combinationOperator, readAdaptive, readRegionInfo } from './jbig2-region-segments.ts';
import { createByteCursor } from './jbig2-segments.ts';
import { decodeSymbolDictionary, type SymbolContexts } from './jbig2-symbols.ts';
import { decodeText } from './jbig2-text.ts';
import {
  arithmeticTextCoding,
  createIntegerSet,
  huffmanTextCoding,
  type RefinementSetup,
  type TextCoding,
} from './jbig2-text-coding.ts';

export type Dictionary = {
  readonly symbols: readonly Bitmap[];
  readonly contexts: SymbolContexts | undefined;
};

const RUN_CODES = 35;
const RUN_CODE_BITS = 4;
const REPEAT_PREVIOUS = 32;
const REPEAT_ZERO_SHORT = 33;
const REPEAT_ZERO_LONG = 34;

type Selection = (choice: number, standards: readonly number[]) => HuffmanTable;

function tableSelection(custom: readonly HuffmanTable[]): Selection {
  let next = 0;
  return (choice, standards) => {
    const standard = standards[choice];
    if (standard !== undefined) return standardTable(standard);
    const table = custom[next];
    if (choice !== 3 || table === undefined) {
      throw new ImageError('JBIG2: selección de tabla de Huffman no válida');
    }
    next += 1;
    return table;
  };
}

export function decodeSymbolSegment(
  data: Uint8Array,
  referred: readonly Dictionary[],
  custom: readonly HuffmanTable[],
  budget: Budget,
): Dictionary {
  const cursor = createByteCursor(data);
  const flags = cursor.u16();
  const huffman = (flags & 1) !== 0;
  const refinementAggregate = (flags & 2) !== 0;
  const template = (flags >> 10) & 3;
  const refinementTemplate = (flags >> 12) & 1;
  const adaptive = huffman ? [] : readAdaptive(cursor, template === 0 ? 4 : 1);
  const refinementAdaptive =
    refinementAggregate && refinementTemplate === 0 ? readAdaptive(cursor, 2) : [];
  const exported = cursor.u32();
  const added = cursor.u32();
  const select = tableSelection(custom);
  const tables = huffman
    ? {
        height: select((flags >> 2) & 3, [4, 5]),
        width: select((flags >> 4) & 3, [2, 3]),
        size: select(((flags >> 6) & 1) * 3, [1]),
        aggregates: select(((flags >> 7) & 1) * 3, [1]),
      }
    : undefined;
  const reused = (flags & 0x100) !== 0 ? referred.at(-1)?.contexts : undefined;
  if ((flags & 0x100) !== 0 && reused === undefined) {
    throw new ImageError('JBIG2: no hay contextos retenidos que reutilizar');
  }
  const retained = (flags & 0x200) !== 0;
  if (retained) spendMemory(budget, genericContextSize(template) + REFINEMENT_CONTEXTS);
  const decoded = decodeSymbolDictionary(
    {
      data: cursor.rest(),
      huffman: tables,
      refinementAggregate,
      template,
      adaptive,
      refinementTemplate,
      refinementAdaptive,
      exported,
      added,
      inputs: concatenate(referred, budget),
      contexts: reused,
    },
    budget,
  );
  return { symbols: decoded.symbols, contexts: retained ? decoded.contexts : undefined };
}

function concatenate(referred: readonly Dictionary[], budget: Budget): readonly Bitmap[] {
  const symbols: Bitmap[] = [];
  for (const dictionary of referred) {
    spendWork(budget, dictionary.symbols.length);
    if (symbols.length + dictionary.symbols.length > MAX_JBIG2_SYMBOL_ARRAY) {
      throw new ImageError('JBIG2: demasiados símbolos');
    }
    for (const symbol of dictionary.symbols) symbols.push(symbol);
  }
  return symbols;
}

export function decodeTextSegment(
  data: Uint8Array,
  referred: readonly Dictionary[],
  custom: readonly HuffmanTable[],
  budget: Budget,
) {
  const cursor = createByteCursor(data);
  const info = readRegionInfo(cursor);
  const flags = cursor.u16();
  const huffman = (flags & 1) !== 0;
  const refine = (flags & 2) !== 0;
  const huffmanFlags = huffman ? cursor.u16() : 0;
  const refinementTemplate = flags >> 15;
  const refinement: RefinementSetup = {
    template: refinementTemplate,
    adaptive: refine && refinementTemplate === 0 ? readAdaptive(cursor, 2) : [],
    contexts: new Uint8Array(REFINEMENT_CONTEXTS),
    budget,
  };
  const instances = cursor.u32();
  const symbols = concatenate(referred, budget);
  const length = symbols.length > 1 ? Math.ceil(Math.log2(symbols.length)) : 0;
  let coding: TextCoding;
  if (huffman) {
    const select = tableSelection(custom);
    const pick = (shift: number, standards: readonly number[]) =>
      select((huffmanFlags >> shift) & 3, standards);
    const tables = {
      first: pick(0, [6, 7]),
      next: pick(2, [8, 9, 10]),
      strip: pick(4, [11, 12, 13]),
      widthDelta: pick(6, [14, 15]),
      heightDelta: pick(8, [14, 15]),
      x: pick(10, [14, 15]),
      y: pick(12, [14, 15]),
      size: select(((huffmanFlags >> 14) & 1) * 3, [1]),
    };
    const reader = createBitReader(cursor.rest());
    const ids = readSymbolTable(reader, symbols.length, budget);
    const symbolId = () => requireHuffman(reader, ids);
    coding = huffmanTextCoding({ reader, tables, symbolId, refine, refinement });
  } else {
    coding = arithmeticTextCoding({
      decoder: new ArithmeticDecoder(cursor.rest()),
      integers: createIntegerSet(),
      ids: new Uint8Array(1 << length),
      codeLength: length,
      refine,
      refinement,
    });
  }
  const bitmap = decodeText(
    coding,
    {
      width: info.width,
      height: info.height,
      instances,
      logStrips: (flags >> 2) & 3,
      corner: (flags >> 4) & 3,
      transposed: (flags & 64) !== 0,
      offset: (flags << 17) >> 27,
      defaultPixel: (flags & 0x200) !== 0 ? 1 : 0,
      operator: combinationOperator((flags >> 7) & 3),
      symbols,
    },
    budget,
  );
  return { info, bitmap };
}

function readSymbolTable(reader: BitReader, count: number, budget: Budget): HuffmanTable {
  requireMemory(budget, count * HUFFMAN_LINE_BYTES);
  spendWork(budget, count * HUFFMAN_LINE_WORK);
  const line = (prefixLength: number, low: number): HuffmanLine => ({
    prefixLength,
    rangeLength: 0,
    low,
    kind: 'range',
  });
  const runs = buildHuffmanTable(
    Array.from({ length: RUN_CODES }, (_, code) => {
      checkData(reader);
      return line(readBits(reader, RUN_CODE_BITS), code);
    }),
  );
  const lines: HuffmanLine[] = [];
  let previous: number | undefined;
  while (lines.length < count) {
    const code = requireHuffman(reader, runs);
    let length = code;
    let repeats = 1;
    if (code === REPEAT_PREVIOUS) {
      if (previous === undefined) throw new ImageError('JBIG2: no hay longitud que repetir');
      length = previous;
      repeats = readBits(reader, 2) + 3;
    } else if (code === REPEAT_ZERO_SHORT) {
      length = 0;
      repeats = readBits(reader, 3) + 3;
    } else if (code === REPEAT_ZERO_LONG) {
      length = 0;
      repeats = readBits(reader, 7) + 11;
    }
    if (lines.length + repeats > count) throw new ImageError('JBIG2: sobran códigos de símbolo');
    for (let index = 0; index < repeats; index++) lines.push(line(length, lines.length));
    previous = length;
  }
  alignToByte(reader);
  return buildHuffmanTable(lines);
}
