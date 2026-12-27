import {
  ArithmeticEncoder,
  BitWriter,
  type Contexts,
  encodeInteger,
  encodeMmr,
  encodeSymbolId,
} from './jbig2-coders.ts';
import {
  adaptivePixels,
  atBytes,
  encodeGeneric,
  encodeRefinement,
  type Rows,
} from './jbig2-fixtures.ts';
import { standard, writeHuffman } from './jbig2-huffman-fixtures.ts';
import { regionInfo, u16, u32 } from './jbig2-segments.ts';

export const BOTTOM_LEFT = 0;
export const TOP_LEFT = 1;
export const BOTTOM_RIGHT = 2;
export const TOP_RIGHT = 3;

const width = (rows: Rows): number => rows[0]?.length ?? 0;

const codeLength = (count: number): number => Math.ceil(Math.log2(count));

function heightClasses(symbols: readonly Rows[]): Rows[][] {
  const classes: Rows[][] = [];
  for (const symbol of symbols) {
    const last = classes.at(-1);
    if (last?.[0]?.length === symbol.length) last.push(symbol);
    else classes.push([symbol]);
  }
  return classes;
}

export type DictionaryOptions = {
  readonly template?: number;
  readonly contexts?: Contexts;
  readonly reuse?: boolean;
  readonly retain?: boolean;
  readonly imported?: number;
  readonly exported?: readonly number[];
};

function exportRuns(total: number, exported: readonly number[]): number[] {
  const runs: number[] = [];
  let flag = false;
  let length = 0;
  for (let index = 0; index < total; index++) {
    if (exported.includes(index) !== flag) {
      runs.push(length);
      flag = !flag;
      length = 0;
    }
    length += 1;
  }
  runs.push(length);
  return runs;
}

function exportedList(symbols: number, options: DictionaryOptions): readonly number[] {
  const imported = options.imported ?? 0;
  return options.exported ?? Array.from({ length: symbols }, (_, index) => imported + index);
}

export function dictionaryData(
  symbols: readonly Rows[],
  options: DictionaryOptions = {},
): number[] {
  const { template = 0, contexts = new Map(), imported = 0 } = options;
  const flags =
    (options.reuse === true ? 0x100 : 0) | (options.retain === true ? 0x200 : 0) | (template << 10);
  for (const key of contexts.keys()) if (typeof key === 'string') contexts.delete(key);
  const encoder = new ArithmeticEncoder();
  let height = 0;
  for (const group of heightClasses(symbols)) {
    encodeInteger(encoder, contexts, 'DH', (group[0]?.length ?? 0) - height);
    height = group[0]?.length ?? 0;
    let previous = 0;
    for (const symbol of group) {
      encodeInteger(encoder, contexts, 'DW', width(symbol) - previous);
      previous = width(symbol);
      encodeGeneric(encoder, contexts, symbol, { template });
    }
    encodeInteger(encoder, contexts, 'DW', 'oob');
  }
  const exported = exportedList(symbols.length, options);
  for (const run of exportRuns(imported + symbols.length, exported)) {
    encodeInteger(encoder, contexts, 'EX', run);
  }
  return [
    ...u16(flags),
    ...atBytes(adaptivePixels({ template })),
    ...u32(exported.length),
    ...u32(symbols.length),
    ...encoder.finish(),
  ];
}

export type HuffmanDictionaryOptions = DictionaryOptions & {
  readonly collective?: 'uncompressed' | 'mmr';
  readonly heightTable?: 4 | 5 | 'custom';
  readonly widthTable?: 2 | 3;
};

export function huffmanDictionaryData(
  symbols: readonly Rows[],
  options: HuffmanDictionaryOptions = {},
): number[] {
  const { collective = 'uncompressed', heightTable = 4, widthTable = 2 } = options;
  const heightCodes = heightTable === 'custom' ? CUSTOM_CODES : standard(heightTable);
  const heightSelection = heightTable === 4 ? 0 : heightTable === 5 ? 1 : 3;
  const flags = 1 | (heightSelection << 2) | ((widthTable === 2 ? 0 : 1) << 4);
  const writer = new BitWriter();
  let height = 0;
  for (const group of heightClasses(symbols)) {
    writeHuffman(writer, heightCodes, (group[0]?.length ?? 0) - height);
    height = group[0]?.length ?? 0;
    let previous = 0;
    for (const symbol of group) {
      writeHuffman(writer, standard(widthTable), width(symbol) - previous);
      previous = width(symbol);
    }
    writeHuffman(writer, standard(widthTable), 'oob');
    const rows = Array.from({ length: height }, (_, y) =>
      group.flatMap((symbol) => symbol[y] ?? []),
    );
    if (collective === 'mmr') {
      const data = encodeMmr(rows, false);
      writeHuffman(writer, standard(1), data.length);
      writer.bytes(data);
    } else {
      writeHuffman(writer, standard(1), 0);
      writer.align();
      for (const row of rows) {
        for (const value of row) writer.number(value, 1);
        writer.align();
      }
    }
  }
  const exported = exportedList(symbols.length, options);
  for (const run of exportRuns((options.imported ?? 0) + symbols.length, exported)) {
    writeHuffman(writer, standard(1), run);
  }
  return [...u16(flags), ...u32(exported.length), ...u32(symbols.length), ...writer.finish()];
}

const CUSTOM_CODES = {
  lines: [
    ['0', 4, 0],
    ['10', 8, 16],
    ['11', 32, -1, 'below'],
  ],
} as const;

export const CUSTOM_TABLE_DATA: readonly number[] = (() => {
  const writer = new BitWriter();
  for (const [prefix, range] of [
    [1, 4],
    [2, 8],
  ]) {
    writer.number(prefix ?? 0, 2);
    writer.number(range ?? 0, 4);
  }
  writer.number(2, 2);
  writer.number(0, 2);
  return [(1 << 1) | (3 << 4), ...u32(0), ...u32(272), ...writer.finish()];
})();

export type Aggregate =
  | { readonly kind: 'refine'; readonly rows: Rows; readonly id: number }
  | {
      readonly kind: 'aggregate';
      readonly rows: Rows;
      readonly parts: readonly { readonly id: number; readonly x: number }[];
    };

export function aggregateDictionaryData(
  inputs: readonly Rows[],
  symbols: readonly Aggregate[],
): number[] {
  const contexts: Contexts = new Map();
  const encoder = new ArithmeticEncoder();
  const known = [...inputs];
  const length = codeLength(inputs.length + symbols.length);
  let height = 0;
  for (const symbol of symbols) {
    encodeInteger(encoder, contexts, 'DH', symbol.rows.length - height);
    height = symbol.rows.length;
    encodeInteger(encoder, contexts, 'DW', width(symbol.rows));
    if (symbol.kind === 'refine') {
      encodeInteger(encoder, contexts, 'AI', 1);
      encodeSymbolId(encoder, contexts, length, symbol.id);
      encodeInteger(encoder, contexts, 'RDX', 0);
      encodeInteger(encoder, contexts, 'RDY', 0);
      encodeRefinement(encoder, contexts, symbol.rows, known[symbol.id] ?? [], { template: 1 });
    } else {
      encodeInteger(encoder, contexts, 'AI', symbol.parts.length);
      encodeInteger(encoder, contexts, 'DT', 0);
      encodeInteger(encoder, contexts, 'DT', 0);
      let position = 0;
      for (const [index, part] of symbol.parts.entries()) {
        encodeInteger(encoder, contexts, index === 0 ? 'FS' : 'DS', part.x - position);
        position = part.x + width(known[part.id] ?? []) - 1;
        encodeSymbolId(encoder, contexts, length, part.id);
        encodeInteger(encoder, contexts, 'RI', 0);
      }
      encodeInteger(encoder, contexts, 'DS', 'oob');
    }
    encodeInteger(encoder, contexts, 'DW', 'oob');
    known.push(symbol.rows);
  }
  encodeInteger(encoder, contexts, 'EX', inputs.length);
  encodeInteger(encoder, contexts, 'EX', symbols.length);
  return [
    ...u16(2 | 0x1000),
    ...atBytes(adaptivePixels({ template: 0 })),
    ...u32(symbols.length),
    ...u32(symbols.length),
    ...encoder.finish(),
  ];
}

export type Instance = {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly refined?: Rows;
};

export type TextOptions = {
  readonly symbols: readonly Rows[];
  readonly instances: readonly Instance[];
  readonly size: Rows;
  readonly strips?: number;
  readonly corner?: number;
  readonly transposed?: boolean;
  readonly offset?: number;
  readonly refine?: boolean;
  readonly extraInstances?: number;
};

type Placement = Instance & { readonly s: number; readonly t: number; readonly advance: number };

function layout(options: TextOptions): Map<number, Placement[]> {
  const { strips = 1, corner = TOP_LEFT, transposed = false } = options;
  const placed = options.instances.map((instance): Placement => {
    const bitmap = instance.refined ?? options.symbols[instance.id] ?? [];
    const right = corner === TOP_RIGHT || corner === BOTTOM_RIGHT;
    const bottom = corner === BOTTOM_LEFT || corner === BOTTOM_RIGHT;
    const t = transposed
      ? instance.x + (right ? width(bitmap) - 1 : 0)
      : instance.y + (bottom ? bitmap.length - 1 : 0);
    const advance = (transposed ? bitmap.length : width(bitmap)) - 1;
    return { ...instance, s: transposed ? instance.y : instance.x, t, advance };
  });
  const grouped = new Map<number, Placement[]>();
  for (const item of placed.toSorted(
    (a, b) => a.t - (a.t % strips) - (b.t - (b.t % strips)) || a.s - b.s,
  )) {
    const strip = item.t - (item.t % strips);
    grouped.set(strip, [...(grouped.get(strip) ?? []), item]);
  }
  return grouped;
}

function textFlags(options: TextOptions, huffman: boolean): number {
  const { strips = 1, corner = TOP_LEFT, transposed = false, offset = 0 } = options;
  return (
    (huffman ? 1 : 0) |
    (options.refine === true ? 2 : 0) |
    (Math.log2(strips) << 2) |
    (corner << 4) |
    (transposed ? 64 : 0) |
    ((offset & 31) << 10) |
    (options.refine === true ? 0x8000 : 0)
  );
}

export function textData(options: TextOptions): number[] {
  const { symbols, strips = 1, offset = 0 } = options;
  const contexts: Contexts = new Map();
  const encoder = new ArithmeticEncoder();
  encodeInteger(encoder, contexts, 'DT', 0);
  let strip = 0;
  let first = 0;
  for (const [t, items] of layout(options)) {
    encodeInteger(encoder, contexts, 'DT', (t - strip) / strips);
    strip = t;
    let position = 0;
    for (const [index, item] of items.entries()) {
      if (index === 0) {
        encodeInteger(encoder, contexts, 'FS', item.s - first);
        first = item.s;
      } else encodeInteger(encoder, contexts, 'DS', item.s - position - offset);
      position = item.s + item.advance;
      if (strips > 1) encodeInteger(encoder, contexts, 'IT', item.t - t);
      encodeSymbolId(encoder, contexts, codeLength(symbols.length), item.id);
      if (options.refine !== true) continue;
      encodeInteger(encoder, contexts, 'RI', item.refined === undefined ? 0 : 1);
      if (item.refined === undefined) continue;
      const source = symbols[item.id] ?? [];
      const extraWidth = width(item.refined) - width(source);
      const extraHeight = item.refined.length - source.length;
      encodeInteger(encoder, contexts, 'RDW', extraWidth);
      encodeInteger(encoder, contexts, 'RDH', extraHeight);
      encodeInteger(encoder, contexts, 'RDX', 0);
      encodeInteger(encoder, contexts, 'RDY', 0);
      encodeRefinement(encoder, contexts, item.refined, source, {
        template: 1,
        dx: Math.floor(extraWidth / 2),
        dy: Math.floor(extraHeight / 2),
      });
    }
    encodeInteger(encoder, contexts, 'DS', 'oob');
  }
  return [
    ...regionInfo(options.size),
    ...u16(textFlags(options, false)),
    ...u32(options.instances.length),
    ...encoder.finish(),
  ];
}

export type HuffmanTextOptions = TextOptions & {
  readonly firstTable?: 6 | 7;
  readonly deltaTable?: 8 | 9 | 10;
  readonly stripTable?: 11 | 12 | 13;
  readonly refinementTable?: 14 | 15;
};

export function huffmanTextData(options: HuffmanTextOptions): number[] {
  const { symbols, strips = 1, offset = 0 } = options;
  const { firstTable = 6, deltaTable = 8, stripTable = 11, refinementTable = 15 } = options;
  const refinementSelection = options.refine === true ? refinementTable - 14 : 0;
  const huffmanFlags =
    (firstTable - 6) |
    ((deltaTable - 8) << 2) |
    ((stripTable - 11) << 4) |
    ((refinementSelection * 0x55) << 6);
  const refinementContexts: Contexts = new Map();
  const writer = new BitWriter();
  const length = Math.max(codeLength(symbols.length), 1);
  for (let code = 0; code < 35; code++) {
    writer.number(code === length || code === 32 ? 1 : 0, 4);
  }
  for (let remaining = symbols.length; remaining > 0; ) {
    writer.code('0');
    remaining -= 1;
    const repeats = Math.min(6, remaining);
    if (repeats < 3) continue;
    writer.code('1');
    writer.number(repeats - 3, 2);
    remaining -= repeats;
  }
  writer.align();
  writeHuffman(writer, standard(stripTable), 1);
  let strip = -strips;
  let first = 0;
  for (const [t, items] of layout(options)) {
    writeHuffman(writer, standard(stripTable), (t - strip) / strips);
    strip = t;
    let position = 0;
    for (const [index, item] of items.entries()) {
      if (index === 0) {
        writeHuffman(writer, standard(firstTable), item.s - first);
        first = item.s;
      } else writeHuffman(writer, standard(deltaTable), item.s - position - offset);
      position = item.s + item.advance;
      writer.number(item.t - t, Math.log2(strips));
      writer.number(item.id, length);
      if (options.refine !== true) continue;
      writer.number(item.refined === undefined ? 0 : 1, 1);
      if (item.refined === undefined) continue;
      const source = symbols[item.id] ?? [];
      const extraWidth = width(item.refined) - width(source);
      const extraHeight = item.refined.length - source.length;
      for (const value of [extraWidth, extraHeight, 0, 0]) {
        writeHuffman(writer, standard(refinementTable), value);
      }
      const encoder = new ArithmeticEncoder();
      encodeRefinement(encoder, refinementContexts, item.refined, source, {
        template: 1,
        dx: Math.floor(extraWidth / 2),
        dy: Math.floor(extraHeight / 2),
      });
      const data = encoder.finish();
      writeHuffman(writer, standard(1), data.length);
      writer.bytes(data);
    }
    writeHuffman(writer, standard(deltaTable), 'oob');
  }
  return [
    ...regionInfo(options.size),
    ...u16(textFlags(options, true)),
    ...u16(huffmanFlags),
    ...u32(options.instances.length),
    ...writer.finish(),
  ];
}
