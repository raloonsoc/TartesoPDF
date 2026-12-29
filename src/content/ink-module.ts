import { PdfError } from '../cos/pdf-error.ts';
import { INK_CODE } from './ink-code.ts';

const LATTICE_ADDRESS = 128 * 1024;
const NODE_WORDS = 4;
const READY_WORD = 3;
const INPUT_ADDRESS = 192 * 1024;
const MAX_PIXELS = 1 << 14;
const INKS = 4;
const CHANNELS = 3;
const OUTPUT_ADDRESS = INPUT_ADDRESS + MAX_PIXELS * INKS;
const PAGE_BYTES = 65536;
const RECENT_ADDRESS = OUTPUT_ADDRESS + MAX_PIXELS * INKS;
const RECENT_BYTES = 8 << 15;
const PAGES = Math.ceil((RECENT_ADDRESS + RECENT_BYTES) / PAGE_BYTES);

export type LatticeNode = readonly [red: number, green: number, blue: number];

export type InkModule = {
  convertRow(row: Uint8Array, output: Uint8Array, width: number): void;
};

export function openInkModule(nodeAt: (index: number) => LatticeNode): InkModule {
  let nodes = new Uint16Array(0);
  const { exports } = new WebAssembly.Instance(
    new WebAssembly.Module(Uint8Array.fromBase64(INK_CODE)),
    {
      lattice: {
        fill_node(index: number) {
          const word = index * NODE_WORDS;
          nodes.set(nodeAt(index), word);
          nodes[word + READY_WORD] = 1;
        },
      },
    },
  );
  const { memory, convert_row } = exports;
  if (!(memory instanceof WebAssembly.Memory) || typeof convert_row !== 'function') {
    throw new PdfError('El módulo de tintas no exporta lo que se esperaba');
  }
  const missing = PAGES - memory.buffer.byteLength / PAGE_BYTES;
  if (missing > 0) memory.grow(missing);
  const bytes = new Uint8Array(memory.buffer);
  nodes = new Uint16Array(memory.buffer, LATTICE_ADDRESS, (INPUT_ADDRESS - LATTICE_ADDRESS) >> 1);
  return {
    convertRow(row, output, width) {
      for (let start = 0; start < width; start += MAX_PIXELS) {
        const count = Math.min(MAX_PIXELS, width - start);
        bytes.set(row.subarray(start * INKS, (start + count) * INKS), INPUT_ADDRESS);
        convert_row(count);
        output.set(
          bytes.subarray(OUTPUT_ADDRESS, OUTPUT_ADDRESS + count * CHANNELS),
          start * CHANNELS,
        );
      }
    },
  };
}
