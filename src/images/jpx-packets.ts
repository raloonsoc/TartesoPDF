import { type JpxBudget, JpxDataError, spendMemory, spendWork } from './jpx-budget.ts';
import { type ByteCursor, bytesLeft, takeBytes } from './jpx-bytes.ts';
import type { CodeBlock, Precinct, PrecinctBand, Segment } from './jpx-geometry.ts';
import type { PacketStyle } from './jpx-markers.ts';
import { decodeTagTree } from './jpx-tag-tree.ts';

export type PacketStreams = {
  readonly body: ByteCursor;
  readonly headers: ByteCursor | undefined;
};

export type PacketReading = {
  readonly streams: PacketStreams;
  readonly style: PacketStyle;
  readonly blockStyles: Uint8Array;
  readonly budget: JpxBudget;
  bytes: number;
};

type Contribution = { readonly segment: Segment; readonly length: number };

type BitReader = {
  readonly cursor: ByteCursor;
  buffer: number;
  count: number;
  last: number;
};

const BYPASS = 1;
const TERMINATE_EACH = 4;
const FIRST_BYPASS_PASSES = 10;
const MAX_PASSES = 100;
const MAX_LENGTH_BITS = 32;
const MAX_ZERO_PLANES = 80;
const START_OF_PACKET = 0x91;
const END_OF_HEADER = 0x92;
const SOP_LENGTH = 6;
const SEGMENT_BYTES = 128;
const CHUNK_BYTES = 96;
const PACKET_WORK = 64;
const BLOCK_WORK = 32;

export function readPacket(reading: PacketReading, precinct: Precinct, layer: number): boolean {
  const { streams, style, budget } = reading;
  const { body } = streams;
  const headers = streams.headers ?? body;
  precinct.nextLayer = layer + 1;
  spendWork(budget, PACKET_WORK);
  if (style.sop) skipMarker(body, START_OF_PACKET, SOP_LENGTH);
  if (bytesLeft(headers) === 0) return false;
  const bits: BitReader = { cursor: headers, buffer: 0, count: 0, last: 0 };
  const contributions: Contribution[] = [];
  if (readBit(bits) === 1) {
    const readOne = (): number => readBit(bits);
    for (const band of precinct.bands) {
      spendWork(budget, band.blocks.length * BLOCK_WORK);
      for (let index = 0; index < band.blocks.length; index++) {
        const blockStyle = reading.blockStyles[precinct.component] ?? 0;
        readBlock(reading, bits, readOne, band, index, layer, blockStyle, contributions);
      }
    }
  }
  if (bits.last === 0xff) takeBytes(headers, 1);
  if (style.eph) skipMarker(headers, END_OF_HEADER, 2);
  for (const { segment, length } of contributions) {
    const available = Math.min(length, bytesLeft(body));
    reserve(reading, CHUNK_BYTES);
    segment.chunks.push(takeBytes(body, available));
    if (available < length) return false;
  }
  return true;
}

function reserve(reading: PacketReading, bytes: number): void {
  spendMemory(reading.budget, bytes);
  reading.bytes += bytes;
}

function skipMarker(cursor: ByteCursor, marker: number, length: number): void {
  const { data, position } = cursor;
  if (data[position] !== 0xff || data[position + 1] !== marker) return;
  cursor.position += Math.min(length, bytesLeft(cursor));
}

function readBit(bits: BitReader): number {
  if (bits.count === 0) {
    const { data, position } = bits.cursor;
    const byte = data[position];
    if (byte === undefined) throw new JpxDataError('JPX: cabecera de paquete truncada');
    bits.cursor.position = position + 1;
    bits.count = bits.last === 0xff ? 7 : 8;
    bits.buffer = byte;
    bits.last = byte;
  }
  bits.count -= 1;
  return (bits.buffer >> bits.count) & 1;
}

function readBits(bits: BitReader, length: number): number {
  let value = 0;
  for (let index = 0; index < length; index++) value = value * 2 + readBit(bits);
  return value;
}

function readBlock(
  reading: PacketReading,
  bits: BitReader,
  readOne: () => number,
  band: PrecinctBand,
  index: number,
  layer: number,
  blockStyle: number,
  contributions: Contribution[],
): void {
  const block = band.blocks[index];
  if (block === undefined) return;
  const x = index % band.blocksWide;
  const y = Math.floor(index / band.blocksWide);
  if (block.segments === undefined) {
    if (!decodeTagTree(band.inclusion, x, y, layer + 1, readOne)) return;
    let threshold = 1;
    while (!decodeTagTree(band.zeros, x, y, threshold, readOne)) {
      threshold += 1;
      if (threshold > MAX_ZERO_PLANES) throw new JpxDataError('JPX: demasiados planos vacíos');
    }
    block.zeroPlanes = threshold - 1;
    block.segments = [];
  } else if (readBit(bits) === 0) {
    return;
  }
  const passes = readPassCount(bits);
  while (readBit(bits) === 1) {
    block.lengthBits += 1;
    if (block.lengthBits > MAX_LENGTH_BITS) throw new JpxDataError('JPX: longitud desmesurada');
  }
  if (block.passes + passes > MAX_PASSES) throw new JpxDataError('JPX: demasiadas pasadas');
  addPasses(reading, bits, block, block.segments, blockStyle, passes, contributions);
}

function addPasses(
  reading: PacketReading,
  bits: BitReader,
  block: CodeBlock,
  segments: Segment[],
  blockStyle: number,
  passes: number,
  contributions: Contribution[],
): void {
  let remaining = passes;
  while (remaining > 0) {
    let segment = segments[segments.length - 1];
    if (segment === undefined || segment.passes >= segment.capacity) {
      reserve(reading, SEGMENT_BYTES);
      segment = { passes: 0, capacity: segmentCapacity(blockStyle, block.passes), chunks: [] };
      segments.push(segment);
    }
    const added = Math.min(remaining, segment.capacity - segment.passes);
    const length = readBits(bits, block.lengthBits + 31 - Math.clz32(added));
    contributions.push({ segment, length });
    segment.passes += added;
    block.passes += added;
    remaining -= added;
  }
}

function segmentCapacity(blockStyle: number, firstPass: number): number {
  if ((blockStyle & TERMINATE_EACH) !== 0) return 1;
  if ((blockStyle & BYPASS) === 0) return MAX_PASSES;
  if (firstPass === 0) return FIRST_BYPASS_PASSES;
  return (firstPass - FIRST_BYPASS_PASSES) % 3 === 0 ? 2 : 1;
}

function readPassCount(bits: BitReader): number {
  if (readBit(bits) === 0) return 1;
  if (readBit(bits) === 0) return 2;
  const short = readBits(bits, 2);
  if (short < 3) return 3 + short;
  const medium = readBits(bits, 5);
  if (medium < 31) return 6 + medium;
  return 37 + readBits(bits, 7);
}
