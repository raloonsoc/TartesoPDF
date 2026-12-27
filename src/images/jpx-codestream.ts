import { ImageError } from './image-error.ts';
import { MAX_JPX_MARKERS, MAX_JPX_TILE_PARTS } from './image-limits.ts';
import { type JpxBudget, JpxDataError, spendMemory, spendWork } from './jpx-budget.ts';
import {
  type ByteCursor,
  bytesLeft,
  cursorOf,
  joinBytes,
  readUint,
  takeBytes,
} from './jpx-bytes.ts';
import {
  type CodingParameters,
  emptyParameters,
  type ImageSize,
  readCodingComponent,
  readCodingDefault,
  readProgressions,
  readQuantizationComponent,
  readQuantizationDefault,
  readRegionShift,
  readSize,
} from './jpx-markers.ts';

export type TileStream = {
  readonly parameters: CodingParameters;
  readonly bodies: Uint8Array[];
  readonly headers: Uint8Array[];
  packedHeaders: boolean;
};

export type Codestream = {
  readonly size: ImageSize;
  readonly main: CodingParameters;
  readonly tiles: ReadonlyMap<number, TileStream>;
  readonly problem: string | undefined;
};

type MainHeader = {
  readonly size: ImageSize;
  readonly parameters: CodingParameters;
  readonly packed: Uint8Array | undefined;
};

type Parsing = {
  readonly cursor: ByteCursor;
  readonly budget: JpxBudget;
  readonly header: MainHeader;
  readonly tiles: Map<number, TileStream>;
  readonly packed: ByteCursor | undefined;
  markers: number;
  parts: number;
};

const START_OF_CODESTREAM = 0xff4f;
const SIZE = 0xff51;
const CODING_DEFAULT = 0xff52;
const CODING_COMPONENT = 0xff53;
const QUANTIZATION_DEFAULT = 0xff5c;
const QUANTIZATION_COMPONENT = 0xff5d;
const REGION = 0xff5e;
const PROGRESSION = 0xff5f;
const PACKED_MAIN = 0xff60;
const PACKED_TILE = 0xff61;
const START_OF_TILE = 0xff90;
const START_OF_DATA = 0xff93;
const END_OF_CODESTREAM = 0xffd9;
const TILE_HEADER_LENGTH = 10;
const TILE_BYTES = 1024;
const MAX_SHORT_COMPONENTS = 256;
const PART_BYTES = 128;
const MARKER_WORK = 64;
const PROGRESSION_BYTES = 128;
const STYLE_BYTES = 320;
const QUANTIZATION_BYTES = 256;
const QUANTIZATION_ENTRY_BYTES = 16;
const SHIFT_BYTES = 64;
const TRUNCATED = 'JPX: el codestream está truncado';

export function readCodestream(data: Uint8Array, budget: JpxBudget): Codestream {
  const cursor = cursorOf(data);
  if (bytesLeft(cursor) < 4 || readUint(cursor, 2) !== START_OF_CODESTREAM) {
    throw new ImageError('JPX: falta el marcador de inicio del codestream');
  }
  const header = readMainHeader(cursor, budget);
  const parsing: Parsing = {
    cursor,
    budget,
    header,
    tiles: new Map(),
    packed: header.packed === undefined ? undefined : cursorOf(header.packed),
    markers: 0,
    parts: 0,
  };
  let problem: string | undefined;
  try {
    problem = readTileParts(parsing);
  } catch (error) {
    if (!(error instanceof JpxDataError)) throw error;
    problem = error.message;
  }
  return { size: header.size, main: header.parameters, tiles: parsing.tiles, problem };
}

function componentIndexBytes(size: ImageSize): number {
  return size.components.length > MAX_SHORT_COMPONENTS ? 2 : 1;
}

function readSegment(cursor: ByteCursor): Uint8Array {
  return takeBytes(cursor, readUint(cursor, 2) - 2);
}

function readMainHeader(cursor: ByteCursor, budget: JpxBudget): MainHeader {
  if (readUint(cursor, 2) !== SIZE) throw new ImageError('JPX: falta el marcador SIZ');
  const size = readSize(readSegment(cursor));
  const parameters = emptyParameters();
  const componentBytes = componentIndexBytes(size);
  const packed: Uint8Array[] = [];
  for (let markers = 0; markers < MAX_JPX_MARKERS; markers++) {
    spendWork(budget, MARKER_WORK);
    const marker = readUint(cursor, 2);
    if (marker === START_OF_TILE) {
      cursor.position -= 2;
      if (parameters.packet === undefined || parameters.quantization === undefined) {
        throw new ImageError('JPX: faltan los marcadores COD o QCD');
      }
      const joined = packed.length > 0 ? joinPacked(packed, budget) : undefined;
      return { size, parameters, packed: joined };
    }
    const segment = readSegment(cursor);
    if (marker === PACKED_MAIN) packed[segment[0] ?? 0] = segment.subarray(1);
    else readParameterMarker(marker, segment, parameters, componentBytes, true, budget);
  }
  throw new ImageError('JPX: demasiados marcadores en la cabecera');
}

function joinPacked(parts: readonly Uint8Array[], budget: JpxBudget): Uint8Array {
  const present = parts.filter((part) => part !== undefined);
  if (present.length > 1) {
    spendMemory(
      budget,
      present.reduce((sum, part) => sum + part.length, 0),
    );
  }
  return joinBytes(present);
}

function readParameterMarker(
  marker: number,
  segment: Uint8Array,
  parameters: CodingParameters,
  componentBytes: number,
  codingAllowed: boolean,
  budget: JpxBudget,
): void {
  if (marker === PROGRESSION) {
    const entries = Math.floor(segment.length / (5 + 2 * componentBytes));
    spendMemory(budget, entries * PROGRESSION_BYTES);
    readProgressions(segment, parameters, componentBytes);
  }
  if (!codingAllowed) return;
  spendMemory(budget, parameterBytes(marker, segment));
  if (marker === CODING_DEFAULT) readCodingDefault(segment, parameters);
  if (marker === CODING_COMPONENT) readCodingComponent(segment, parameters, componentBytes);
  if (marker === QUANTIZATION_DEFAULT) readQuantizationDefault(segment, parameters);
  if (marker === QUANTIZATION_COMPONENT) {
    readQuantizationComponent(segment, parameters, componentBytes);
  }
  if (marker === REGION) readRegionShift(segment, parameters, componentBytes);
}

function parameterBytes(marker: number, segment: Uint8Array): number {
  if (marker === CODING_DEFAULT || marker === CODING_COMPONENT) return STYLE_BYTES;
  if (marker === QUANTIZATION_DEFAULT || marker === QUANTIZATION_COMPONENT) {
    return QUANTIZATION_BYTES + segment.length * QUANTIZATION_ENTRY_BYTES;
  }
  return marker === REGION ? SHIFT_BYTES : 0;
}

function readTileParts(parsing: Parsing): string | undefined {
  const { cursor } = parsing;
  while (bytesLeft(cursor) >= 2) {
    const marker = readUint(cursor, 2);
    if (marker === END_OF_CODESTREAM) return undefined;
    if (marker !== START_OF_TILE) return 'JPX: hay datos inesperados tras una parte de baldosa';
    parsing.parts += 1;
    if (parsing.parts > MAX_JPX_TILE_PARTS) {
      throw new ImageError('JPX: demasiadas partes de baldosa');
    }
    if (!readTilePart(parsing)) return TRUNCATED;
  }
  return undefined;
}

function readTilePart(parsing: Parsing): boolean {
  const { cursor, budget, header } = parsing;
  const start = cursor.position - 2;
  if (readUint(cursor, 2) !== TILE_HEADER_LENGTH) throw new JpxDataError('JPX: SOT no válido');
  const index = readUint(cursor, 2);
  const length = readUint(cursor, 4);
  const part = readUint(cursor, 1);
  readUint(cursor, 1);
  if (index >= header.size.tilesWide * header.size.tilesHigh) {
    throw new JpxDataError('JPX: una parte pertenece a una baldosa que no existe');
  }
  const end = length === 0 ? cursor.data.length : start + length;
  const tile = tileStream(parsing, index);
  spendMemory(budget, PART_BYTES);
  readTileHeader(parsing, tile, part === 0);
  const available = Math.min(end, cursor.data.length) - cursor.position;
  if (available < 0) throw new JpxDataError('JPX: una parte de baldosa mide menos que su cabecera');
  let body = takeBytes(cursor, available);
  const complete = end <= cursor.data.length;
  const last = body.length - 2;
  if (length === 0 && body[last] === 0xff && body[last + 1] === 0xd9) {
    body = body.subarray(0, last);
  }
  tile.bodies.push(body);
  return complete;
}

function tileStream(parsing: Parsing, index: number): TileStream {
  const existing = parsing.tiles.get(index);
  if (existing !== undefined) return existing;
  spendMemory(parsing.budget, TILE_BYTES);
  const tile: TileStream = {
    parameters: emptyParameters(),
    bodies: [],
    headers: [],
    packedHeaders: parsing.packed !== undefined,
  };
  parsing.tiles.set(index, tile);
  return tile;
}

function readTileHeader(parsing: Parsing, tile: TileStream, first: boolean): void {
  const { cursor, budget, header, packed } = parsing;
  const componentBytes = componentIndexBytes(header.size);
  const headers: Uint8Array[] = [];
  for (;;) {
    parsing.markers += 1;
    if (parsing.markers > MAX_JPX_MARKERS) throw new ImageError('JPX: demasiados marcadores');
    spendWork(budget, MARKER_WORK);
    const marker = readUint(cursor, 2);
    if (marker === START_OF_DATA) break;
    const segment = readSegment(cursor);
    if (marker === PACKED_TILE) headers[segment[0] ?? 0] = segment.subarray(1);
    else readParameterMarker(marker, segment, tile.parameters, componentBytes, first, budget);
  }
  if (headers.length > 0) {
    tile.packedHeaders = true;
    tile.headers.push(joinPacked(headers, budget));
  }
  if (packed !== undefined && bytesLeft(packed) >= 4) {
    const size = readUint(packed, 4);
    tile.headers.push(takeBytes(packed, Math.min(size, bytesLeft(packed))));
  }
}
