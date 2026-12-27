import { ImageError } from './image-error.ts';
import { type JpxBudget, spendMemory } from './jpx-budget.ts';
import { MAX_JPX_BOXES, MAX_JPX_COMPONENTS, MAX_JPX_PALETTE_ENTRIES } from './image-limits.ts';
import { CIELAB_PARAMETER_COUNT } from './jpx-cielab.ts';
import { type ByteCursor, bytesLeft, cursorOf, readUint, takeBytes } from './jpx-bytes.ts';

export type JpxColorSpace = 'gray' | 'rgb' | 'cmyk' | 'sycc' | 'cielab';

export type PaletteColumn = {
  readonly depth: number;
  readonly values: Uint16Array;
};

export type ComponentMapping = {
  readonly component: number;
  readonly column: number | undefined;
};

export type ChannelDefinition = {
  readonly channel: number;
  readonly type: number;
  readonly association: number;
};

export type JpxContainer = {
  codestream: Uint8Array;
  color: JpxColorSpace | undefined;
  cielab: readonly number[] | undefined;
  palette: readonly PaletteColumn[] | undefined;
  mapping: readonly ComponentMapping[] | undefined;
  definitions: readonly ChannelDefinition[];
};

type Box = { readonly type: string; readonly content: Uint8Array };

const SIGNATURE = [0, 0, 0, 12, 0x6a, 0x50, 0x20, 0x20];
const ENUMERATED_METHOD = 1;
const ICC_METHODS: ReadonlySet<number> = new Set([2, 3]);
const ICC_SPACE_OFFSET = 16;
const CIELAB_SPACE = 14;
const EXTENDED_LENGTH = 1;
const SHORT_HEADER = 8;
const LONG_HEADER = 16;

const ENUMERATED_SPACES: ReadonlyMap<number, JpxColorSpace> = new Map([
  [12, 'cmyk'],
  [16, 'rgb'],
  [17, 'gray'],
  [18, 'sycc'],
]);

const ICC_SPACES: ReadonlyMap<string, JpxColorSpace> = new Map([
  ['GRAY', 'gray'],
  ['RGB ', 'rgb'],
  ['CMYK', 'cmyk'],
]);

export function readContainer(data: Uint8Array, budget: JpxBudget): JpxContainer {
  const container: JpxContainer = {
    codestream: data,
    color: undefined,
    cielab: undefined,
    palette: undefined,
    mapping: undefined,
    definitions: [],
  };
  if (!SIGNATURE.every((byte, index) => data[index] === byte)) return container;
  const codestream = readBoxes(data, container, budget);
  if (codestream === undefined) throw new ImageError('JPX: el fichero JP2 no tiene codestream');
  container.codestream = codestream;
  return container;
}

function readBoxes(
  data: Uint8Array,
  container: JpxContainer,
  budget: JpxBudget,
): Uint8Array | undefined {
  const cursor = cursorOf(data);
  for (let count = 0; count < MAX_JPX_BOXES; count++) {
    const box = readBox(cursor);
    if (box === undefined) return undefined;
    if (box.type === 'jp2c') return box.content;
    if (box.type === 'jp2h') readHeaderBoxes(box.content, container, budget);
  }
  throw new ImageError('JPX: demasiadas cajas en el fichero JP2');
}

function readHeaderBoxes(data: Uint8Array, container: JpxContainer, budget: JpxBudget): void {
  const cursor = cursorOf(data);
  let hasColor = false;
  for (let count = 0; count < MAX_JPX_BOXES; count++) {
    const box = readBox(cursor);
    if (box === undefined) return;
    if (box.type === 'colr' && !hasColor) hasColor = readColor(box.content, container);
    if (box.type === 'pclr') container.palette = readPalette(box.content, budget);
    if (box.type === 'cmap') container.mapping = readMapping(box.content);
    if (box.type === 'cdef') container.definitions = readDefinitions(box.content);
  }
  throw new ImageError('JPX: demasiadas cajas en la cabecera JP2');
}

function readBox(cursor: ByteCursor): Box | undefined {
  if (bytesLeft(cursor) < SHORT_HEADER) return undefined;
  let length = readUint(cursor, 4);
  const type = String.fromCharCode(...takeBytes(cursor, 4));
  let header = SHORT_HEADER;
  if (length === EXTENDED_LENGTH) {
    if (bytesLeft(cursor) < LONG_HEADER - SHORT_HEADER) return undefined;
    length = readUint(cursor, LONG_HEADER - SHORT_HEADER);
    header = LONG_HEADER;
  }
  const available = bytesLeft(cursor);
  const size = length === 0 ? available : length - header;
  if (size < 0) throw new ImageError('JPX: una caja JP2 declara una longitud imposible');
  return { type, content: takeBytes(cursor, Math.min(size, available)) };
}

function readColor(data: Uint8Array, container: JpxContainer): boolean {
  const cursor = cursorOf(data);
  const method = readUint(cursor, 1);
  takeBytes(cursor, 2);
  if (method === ENUMERATED_METHOD) {
    const space = readUint(cursor, 4);
    if (space === CIELAB_SPACE) {
      container.color = 'cielab';
      container.cielab = readCielabParameters(cursor);
      return true;
    }
    container.color = ENUMERATED_SPACES.get(space);
    return container.color !== undefined;
  }
  if (!ICC_METHODS.has(method)) return false;
  const profile = data.subarray(cursor.position);
  const signature = profile.subarray(ICC_SPACE_OFFSET, ICC_SPACE_OFFSET + 4);
  container.color = ICC_SPACES.get(String.fromCharCode(...signature));
  return true;
}

function readCielabParameters(cursor: ByteCursor): number[] | undefined {
  if (bytesLeft(cursor) < CIELAB_PARAMETER_COUNT * 4) return undefined;
  return Array.from({ length: CIELAB_PARAMETER_COUNT }, () => readUint(cursor, 4));
}

function readPalette(data: Uint8Array, budget: JpxBudget): PaletteColumn[] {
  const cursor = cursorOf(data);
  const entries = readUint(cursor, 2);
  const columns = readUint(cursor, 1);
  if (entries < 1 || entries > MAX_JPX_PALETTE_ENTRIES) {
    throw new ImageError(`JPX: paleta con ${entries} entradas`);
  }
  if (columns < 1 || columns > MAX_JPX_COMPONENTS) {
    throw new ImageError(`JPX: paleta con ${columns} columnas`);
  }
  spendMemory(budget, columns * entries * Uint16Array.BYTES_PER_ELEMENT);
  const palette = Array.from({ length: columns }, () => {
    const depth = (readUint(cursor, 1) & 0x7f) + 1;
    if (depth > 16) throw new ImageError(`JPX: paleta de ${depth} bits no admitida`);
    return { depth, values: new Uint16Array(entries) };
  });
  for (let entry = 0; entry < entries; entry++) {
    for (const column of palette) {
      const value = readUint(cursor, column.depth > 8 ? 2 : 1);
      column.values[entry] = value & ((1 << column.depth) - 1);
    }
  }
  return palette;
}

function readMapping(data: Uint8Array): ComponentMapping[] {
  const cursor = cursorOf(data);
  const count = Math.floor(data.length / 4);
  if (count > MAX_JPX_COMPONENTS) throw new ImageError('JPX: demasiados canales en cmap');
  return Array.from({ length: count }, () => {
    const component = readUint(cursor, 2);
    const usesPalette = readUint(cursor, 1) === 1;
    const column = readUint(cursor, 1);
    return { component, column: usesPalette ? column : undefined };
  });
}

function readDefinitions(data: Uint8Array): ChannelDefinition[] {
  const cursor = cursorOf(data);
  const count = readUint(cursor, 2);
  if (count > MAX_JPX_COMPONENTS) throw new ImageError('JPX: demasiados canales en cdef');
  return Array.from({ length: count }, () => ({
    channel: readUint(cursor, 2),
    type: readUint(cursor, 2),
    association: readUint(cursor, 2),
  }));
}
