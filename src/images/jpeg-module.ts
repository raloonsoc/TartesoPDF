import { ImageError } from './image-error.ts';
import { JPEG_CODE } from './jpeg-code.ts';
import type { HuffmanTable } from './jpeg-huffman.ts';
import { BLOCK_SIDE, type BlockShape } from './jpeg-coefficients.ts';
import type { ParsedJpegHeader } from './jpeg-parse.ts';
import type { JpegScale } from './jpeg-scale.ts';
import { BLOCK_AREA } from './jpeg-scan-common.ts';

const WHOLE_BLOCK: BlockShape = { pointsX: BLOCK_SIDE, pointsY: BLOCK_SIDE };
const PAGE_BYTES = 65536;
const SCAN_ADDRESS = 128 * 1024;
const STATE_ADDRESS = SCAN_ADDRESS + 1024;
const STATE_BYTES = 40;
const HUFFMAN_ADDRESS = SCAN_ADDRESS + 2048;
const HUFFMAN_BYTES = 1488;
const CODE_LENGTHS = 17;
const SYMBOL_COUNT_WORD = 3 * CODE_LENGTHS;
const LOOKUP_OFFSET = (SYMBOL_COUNT_WORD + 1) * 4;
const LOOKUP_SIZE = 512;
const SYMBOLS_OFFSET = LOOKUP_OFFSET + LOOKUP_SIZE * 2;
const MAX_SYMBOLS = 256;
const AC_TABLES = 4;
const QUANTIZATION_ADDRESS = SCAN_ADDRESS + 32 * 1024;
const HEAP_ADDRESS = 192 * 1024;
const ALIGNMENT = 16;
const RGB_CHANNELS = 3;
const INK_CHANNELS = 4;
const MAX_MODULE_BYTES = 64 * 1024 * 1024;
const RETAINED_MODULE_BYTES = 8 * 1024 * 1024;
const MAX_IDLE_MODULES = 2;

type Exports = {
  readonly memory: WebAssembly.Memory;
  readonly begin_scan: () => void;
  readonly decode_row: () => number;
  readonly convert_row: (
    luma: number,
    blue: number,
    red: number,
    output: number,
    width: number,
    halved: number,
  ) => void;
  readonly complement_row: (colors: number, black: number, output: number, width: number) => void;
};

export type JpegModule = {
  readonly planes: readonly Uint8Array[];
  decodeRow(): boolean;
  convertRow(luma: number, blue: number, red: number, halved: boolean): Uint8Array;
  convertInkRow(
    luma: number,
    blue: number,
    red: number,
    black: number,
    halved: boolean,
  ): Uint8Array;
  release(): void;
};

type ScanComponentTables = {
  readonly h: number;
  readonly v: number;
  readonly blocksWide: number;
  readonly dcTable: number;
  readonly acTable: number;
  readonly dc: HuffmanTable;
  readonly ac: HuffmanTable;
  readonly quantizationId: number;
  readonly quantization: Uint16Array;
  readonly componentIndex: number;
};

let compiled: WebAssembly.Module | undefined;
const idle: Exports[] = [];

export function openJpegModule(
  data: Uint8Array,
  header: ParsedJpegHeader,
  scale: JpegScale,
): JpegModule | undefined {
  const { frame, tables, firstScan } = header;
  const components = scanComponents(header);
  if (components === undefined) return undefined;
  const { width, shapes } = scale;
  const planeBytes = frame.components.map((component, index) => {
    const { pointsX, pointsY } = shapes[index] ?? WHOLE_BLOCK;
    return component.blocksWide * component.v * pointsX * pointsY;
  });
  let end = HEAP_ADDRESS;
  const reserve = (bytes: number): number => {
    const address = end;
    end += Math.ceil(bytes / ALIGNMENT) * ALIGNMENT;
    return address;
  };
  const planeAddresses = planeBytes.map(reserve);
  const rowBytes = width * RGB_CHANNELS;
  const output = reserve(rowBytes);
  const inkBytes = frame.components.length === INK_CHANNELS ? width * INK_CHANNELS : 0;
  const inks = reserve(inkBytes);
  const scanData = data.subarray(firstScan.dataStart);
  const input = reserve(scanData.length);
  if (end > MAX_MODULE_BYTES) return undefined;
  const exports = idle.pop() ?? instantiate();
  const { memory } = exports;
  const missing = Math.ceil(end / PAGE_BYTES) - memory.buffer.byteLength / PAGE_BYTES;
  if (missing > 0) memory.grow(missing);
  const { buffer } = memory;
  const bytes = new Uint8Array(buffer);
  bytes.set(scanData, input);
  bytes.fill(0, STATE_ADDRESS, STATE_ADDRESS + STATE_BYTES);
  new Uint32Array(buffer, SCAN_ADDRESS).set([
    input,
    scanData.length,
    frame.mcuCols,
    tables.restartInterval,
    components.length,
    ...components.flatMap((component) => {
      const { pointsX, pointsY } = shapes[component.componentIndex] ?? WHOLE_BLOCK;
      return [
        component.h,
        component.v,
        component.blocksWide,
        planeAddresses[component.componentIndex] ?? 0,
        component.dcTable,
        AC_TABLES + component.acTable,
        component.quantizationId,
        pointsX,
        pointsY,
      ];
    }),
  ]);
  for (const component of components) {
    writeHuffman(buffer, component.dcTable, component.dc);
    writeHuffman(buffer, AC_TABLES + component.acTable, component.ac);
    const address = QUANTIZATION_ADDRESS + component.quantizationId * BLOCK_AREA * 2;
    new Uint16Array(buffer, address, BLOCK_AREA).set(component.quantization);
  }
  exports.begin_scan();
  const convertColors = (luma: number, blue: number, red: number, halved: boolean): void =>
    exports.convert_row(
      (planeAddresses[0] ?? 0) + luma,
      (planeAddresses[1] ?? 0) + blue,
      (planeAddresses[2] ?? 0) + red,
      output,
      width,
      halved ? 1 : 0,
    );
  return {
    planes: planeAddresses.map(
      (address, index) => new Uint8Array(buffer, address, planeBytes[index] ?? 0),
    ),
    decodeRow: () => exports.decode_row() !== 0,
    convertRow(luma, blue, red, halved) {
      convertColors(luma, blue, red, halved);
      return bytes.slice(output, output + rowBytes);
    },
    convertInkRow(luma, blue, red, black, halved) {
      convertColors(luma, blue, red, halved);
      exports.complement_row(output, (planeAddresses[3] ?? 0) + black, inks, width);
      return bytes.slice(inks, inks + inkBytes);
    },
    release() {
      if (buffer.byteLength <= RETAINED_MODULE_BYTES && idle.length < MAX_IDLE_MODULES) {
        idle.push(exports);
      }
    },
  };
}

function scanComponents(header: ParsedJpegHeader): ScanComponentTables[] | undefined {
  const { frame, tables, firstScan } = header;
  const found: ScanComponentTables[] = [];
  for (const { componentIndex, dcTable, acTable } of firstScan.components) {
    const component = frame.components[componentIndex];
    const dc = tables.dc[dcTable];
    const ac = tables.ac[acTable];
    const quantization = tables.quantization[component?.quantizationId ?? -1];
    if (
      component === undefined ||
      dc === undefined ||
      ac === undefined ||
      quantization === undefined
    ) {
      return undefined;
    }
    const { h, v, blocksWide, quantizationId } = component;
    found.push({
      h,
      v,
      blocksWide,
      dcTable,
      acTable,
      dc,
      ac,
      quantizationId,
      quantization,
      componentIndex,
    });
  }
  return found;
}

function writeHuffman(buffer: ArrayBufferLike, index: number, table: HuffmanTable): void {
  const address = HUFFMAN_ADDRESS + index * HUFFMAN_BYTES;
  const words = new Int32Array(buffer, address, SYMBOL_COUNT_WORD + 1);
  words.set(table.minCode);
  words.set(table.maxCode, CODE_LENGTHS);
  words.set(table.valueIndex, 2 * CODE_LENGTHS);
  words[SYMBOL_COUNT_WORD] = table.symbols.length;
  new Uint16Array(buffer, address + LOOKUP_OFFSET, LOOKUP_SIZE).set(table.lookup);
  new Uint8Array(buffer, address + SYMBOLS_OFFSET, MAX_SYMBOLS).set(
    table.symbols.subarray(0, MAX_SYMBOLS),
  );
}

function instantiate(): Exports {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(JPEG_CODE));
  const { memory, begin_scan, decode_row, convert_row, complement_row } = new WebAssembly.Instance(
    compiled,
  ).exports;
  if (
    !(memory instanceof WebAssembly.Memory) ||
    typeof begin_scan !== 'function' ||
    typeof decode_row !== 'function' ||
    typeof convert_row !== 'function' ||
    typeof complement_row !== 'function'
  ) {
    throw new ImageError('El módulo de JPEG no exporta lo que se esperaba');
  }
  return { memory, begin_scan, decode_row, convert_row, complement_row } as Exports;
}
