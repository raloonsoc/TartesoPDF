import { ArithmeticEncoder, BitWriter, type Contexts } from './jbig2-coders.ts';
import { encodeRefinement, type Rows } from './jbig2-fixtures.ts';
import { standard, writeHuffman } from './jbig2-huffman-fixtures.ts';
import { u16, u32 } from './jbig2-segments.ts';

export type HuffmanAggregate =
  | { readonly kind: 'refine'; readonly rows: Rows; readonly id: number }
  | {
      readonly kind: 'aggregate';
      readonly rows: Rows;
      readonly parts: readonly { readonly id: number; readonly x: number }[];
    };

const width = (rows: Rows): number => rows[0]?.length ?? 0;

export function huffmanAggregateData(
  inputs: readonly Rows[],
  symbols: readonly HuffmanAggregate[],
): number[] {
  const writer = new BitWriter();
  const known = [...inputs];
  const length = Math.max(Math.ceil(Math.log2(inputs.length + symbols.length)), 1);
  const contexts: Contexts = new Map();
  let height = 0;
  let previous: number | undefined;
  for (const symbol of symbols) {
    if (previous === undefined || symbol.rows.length !== height) {
      if (previous !== undefined) writeHuffman(writer, standard(3), 'oob');
      writeHuffman(writer, standard(4), symbol.rows.length - height);
      height = symbol.rows.length;
      previous = 0;
    }
    writeHuffman(writer, standard(3), width(symbol.rows) - previous);
    previous = width(symbol.rows);
    if (symbol.kind === 'refine') {
      writeHuffman(writer, standard(1), 1);
      writer.number(symbol.id, length);
      writeHuffman(writer, standard(15), 0);
      writeHuffman(writer, standard(15), 0);
      const encoder = new ArithmeticEncoder();
      encodeRefinement(encoder, contexts, symbol.rows, known[symbol.id] ?? [], { template: 1 });
      const data = encoder.finish();
      writeHuffman(writer, standard(1), data.length);
      writer.bytes(data);
    } else {
      writeHuffman(writer, standard(1), symbol.parts.length);
      writeHuffman(writer, standard(11), 1);
      writeHuffman(writer, standard(11), 1);
      let position = 0;
      for (const [index, part] of symbol.parts.entries()) {
        writeHuffman(writer, standard(index === 0 ? 6 : 8), part.x - position);
        position = part.x + width(known[part.id] ?? []) - 1;
        writer.number(part.id, length);
        writer.number(0, 1);
      }
      writeHuffman(writer, standard(8), 'oob');
    }
    known.push(symbol.rows);
  }
  writeHuffman(writer, standard(3), 'oob');
  writeHuffman(writer, standard(1), inputs.length);
  writeHuffman(writer, standard(1), symbols.length);
  return [
    ...u16(1 | 2 | 0x10 | 0x1000),
    ...u32(symbols.length),
    ...u32(symbols.length),
    ...writer.finish(),
  ];
}
