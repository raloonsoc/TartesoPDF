import { ImageError } from './image-error.ts';
import { idctBlock } from './jpeg-idct.ts';
import type { JpegFrame } from './jpeg-types.ts';

const BLOCK_SIZE = 8;
const MAX_ROW_BUFFER_BYTES = 256 * 1024 * 1024;
const CR_OFFSET = 128;
const MAX_CHANNEL = 255;
const RED_CR = 1.402;
const GREEN_CB = 0.344136;
const GREEN_CR = 0.714136;
const BLUE_CB = 1.772;

export type JpegRowBuffers = {
  readonly frame: JpegFrame;
  readonly buffers: readonly Uint8Array[];
  clear(): void;
  putBlock(
    componentIndex: number,
    blockX: number,
    blockRowInMcu: number,
    coefficients: Int16Array,
    offset: number,
    quantization: Uint16Array,
  ): void;
};

export function createJpegRowBuffers(frame: JpegFrame): JpegRowBuffers {
  const buffers: Uint8Array[] = [];
  let totalBytes = 0;
  for (const component of frame.components) {
    const stride = component.blocksWide * BLOCK_SIZE;
    const rows = BLOCK_SIZE * component.v;
    const size = stride * rows;
    totalBytes += size;
    if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_ROW_BUFFER_BYTES) {
      throw new ImageError('La imagen JPEG supera el tope de buffers de fila');
    }
    buffers.push(new Uint8Array(size));
  }
  return {
    frame,
    buffers,
    clear() {
      for (const buffer of buffers) buffer.fill(0);
    },
    putBlock(componentIndex, blockX, blockRowInMcu, coefficients, offset, quantization) {
      const component = frame.components[componentIndex];
      const destination = buffers[componentIndex];
      if (component === undefined || destination === undefined) {
        throw new ImageError('Componente JPEG inexistente al dibujar');
      }
      if (blockX < 0 || blockX >= component.blocksWide) return;
      if (blockRowInMcu < 0 || blockRowInMcu >= component.v) return;
      idctBlock(
        coefficients,
        offset,
        quantization,
        destination,
        component.blocksWide * BLOCK_SIZE,
        blockX * BLOCK_SIZE,
        blockRowInMcu * BLOCK_SIZE,
      );
    },
  };
}

export function* generateJpegRows(
  frame: JpegFrame,
  buffers: JpegRowBuffers,
  fillMcuRow: (mcuRow: number) => void,
): Generator<Uint8Array, void, void> {
  const horizontalMaps = createHorizontalMaps(frame);
  const rowSpan = BLOCK_SIZE * frame.maxV;
  const rowOffsets = createRowOffsets(frame, rowSpan);
  for (let mcuRow = 0; mcuRow < frame.mcuRows; mcuRow++) {
    fillMcuRow(mcuRow);
    for (let localRow = 0; localRow < rowSpan; localRow++) {
      const globalRow = mcuRow * rowSpan + localRow;
      if (globalRow >= frame.height) return;
      yield convertRow(frame, buffers, localRow, horizontalMaps, rowOffsets);
    }
  }
}

function createHorizontalMaps(frame: JpegFrame): readonly Uint32Array[] {
  const maps: Uint32Array[] = [];
  for (const component of frame.components) {
    const map = new Uint32Array(frame.width);
    for (let x = 0; x < frame.width; x++) {
      map[x] = Math.floor((x * component.h) / frame.maxH);
    }
    maps.push(map);
  }
  return maps;
}

function createRowOffsets(frame: JpegFrame, rowSpan: number): readonly Uint32Array[] {
  const offsets: Uint32Array[] = [];
  for (const component of frame.components) {
    const stride = component.blocksWide * BLOCK_SIZE;
    const map = new Uint32Array(rowSpan);
    for (let row = 0; row < rowSpan; row++) {
      map[row] = Math.floor((row * component.v) / frame.maxV) * stride;
    }
    offsets.push(map);
  }
  return offsets;
}

function convertRow(
  frame: JpegFrame,
  buffers: JpegRowBuffers,
  localRow: number,
  horizontalMaps: readonly Uint32Array[],
  rowOffsets: readonly Uint32Array[],
): Uint8Array {
  const width = frame.width;
  const count = frame.components.length;
  if (count === 1)
    return convertGrayRow(width, buffers.buffers[0], horizontalMaps[0], rowOffsets[0], localRow);
  if (count === 3) {
    const output = new Uint8Array(width * 3);
    if (isRgbFrame(frame)) {
      convertRgbRow(width, output, buffers.buffers, horizontalMaps, rowOffsets, localRow);
    } else {
      convertYccRow(width, output, buffers.buffers, horizontalMaps, rowOffsets, localRow, 3);
    }
    return output;
  }
  const output = new Uint8Array(width * 4);
  if (frame.adobeTransform === 2) {
    convertYccRow(width, output, buffers.buffers, horizontalMaps, rowOffsets, localRow, 4);
  } else {
    convertRaw4Row(width, output, buffers.buffers, horizontalMaps, rowOffsets, localRow);
  }
  return output;
}

function isRgbFrame(frame: JpegFrame): boolean {
  if (frame.adobeTransform !== undefined) return frame.adobeTransform === 0;
  const [first, second, third] = frame.components;
  return first?.id === 0x52 && second?.id === 0x47 && third?.id === 0x42;
}

function convertGrayRow(
  width: number,
  buffer: Uint8Array | undefined,
  horizontalMap: Uint32Array | undefined,
  rowOffsets: Uint32Array | undefined,
  localRow: number,
): Uint8Array {
  const output = new Uint8Array(width);
  if (buffer === undefined || horizontalMap === undefined || rowOffsets === undefined)
    return output;
  const base = rowOffsets[localRow] ?? 0;
  for (let x = 0; x < width; x++) output[x] = buffer[base + (horizontalMap[x] ?? 0)] ?? 0;
  return output;
}

function convertRgbRow(
  width: number,
  output: Uint8Array,
  buffers: readonly Uint8Array[],
  maps: readonly Uint32Array[],
  rowOffsets: readonly Uint32Array[],
  localRow: number,
): void {
  const red = buffers[0];
  const green = buffers[1];
  const blue = buffers[2];
  const redMap = maps[0];
  const greenMap = maps[1];
  const blueMap = maps[2];
  if (
    red === undefined ||
    green === undefined ||
    blue === undefined ||
    redMap === undefined ||
    greenMap === undefined ||
    blueMap === undefined
  ) {
    return;
  }
  const redBase = rowOffsets[0]?.[localRow] ?? 0;
  const greenBase = rowOffsets[1]?.[localRow] ?? 0;
  const blueBase = rowOffsets[2]?.[localRow] ?? 0;
  for (let x = 0; x < width; x++) {
    const offset = x * 3;
    output[offset] = red[redBase + (redMap[x] ?? 0)] ?? 0;
    output[offset + 1] = green[greenBase + (greenMap[x] ?? 0)] ?? 0;
    output[offset + 2] = blue[blueBase + (blueMap[x] ?? 0)] ?? 0;
  }
}

function convertRaw4Row(
  width: number,
  output: Uint8Array,
  buffers: readonly Uint8Array[],
  maps: readonly Uint32Array[],
  rowOffsets: readonly Uint32Array[],
  localRow: number,
): void {
  const first = buffers[0];
  const second = buffers[1];
  const third = buffers[2];
  const fourth = buffers[3];
  if (first === undefined || second === undefined || third === undefined || fourth === undefined) {
    return;
  }
  const firstMap = maps[0];
  const secondMap = maps[1];
  const thirdMap = maps[2];
  const fourthMap = maps[3];
  if (
    firstMap === undefined ||
    secondMap === undefined ||
    thirdMap === undefined ||
    fourthMap === undefined
  ) {
    return;
  }
  const firstBase = rowOffsets[0]?.[localRow] ?? 0;
  const secondBase = rowOffsets[1]?.[localRow] ?? 0;
  const thirdBase = rowOffsets[2]?.[localRow] ?? 0;
  const fourthBase = rowOffsets[3]?.[localRow] ?? 0;
  for (let x = 0; x < width; x++) {
    const offset = x * 4;
    output[offset] = first[firstBase + (firstMap[x] ?? 0)] ?? 0;
    output[offset + 1] = second[secondBase + (secondMap[x] ?? 0)] ?? 0;
    output[offset + 2] = third[thirdBase + (thirdMap[x] ?? 0)] ?? 0;
    output[offset + 3] = fourth[fourthBase + (fourthMap[x] ?? 0)] ?? 0;
  }
}

function convertYccRow(
  width: number,
  output: Uint8Array,
  buffers: readonly Uint8Array[],
  maps: readonly Uint32Array[],
  rowOffsets: readonly Uint32Array[],
  localRow: number,
  outputComponents: 3 | 4,
): void {
  const luma = buffers[0];
  const blueChroma = buffers[1];
  const redChroma = buffers[2];
  const lumaMap = maps[0];
  const blueMap = maps[1];
  const redMap = maps[2];
  if (
    luma === undefined ||
    blueChroma === undefined ||
    redChroma === undefined ||
    lumaMap === undefined ||
    blueMap === undefined ||
    redMap === undefined
  ) {
    return;
  }
  const lumaBase = rowOffsets[0]?.[localRow] ?? 0;
  const blueBase = rowOffsets[1]?.[localRow] ?? 0;
  const redBase = rowOffsets[2]?.[localRow] ?? 0;
  const fourth = outputComponents === 4 ? buffers[3] : undefined;
  const fourthMap = outputComponents === 4 ? maps[3] : undefined;
  const fourthBase = outputComponents === 4 ? (rowOffsets[3]?.[localRow] ?? 0) : 0;
  for (let x = 0; x < width; x++) {
    const y = luma[lumaBase + (lumaMap[x] ?? 0)] ?? 0;
    const cb = (blueChroma[blueBase + (blueMap[x] ?? 0)] ?? 0) - CR_OFFSET;
    const cr = (redChroma[redBase + (redMap[x] ?? 0)] ?? 0) - CR_OFFSET;
    const offset = x * outputComponents;
    const red = clampByte(y + RED_CR * cr);
    const green = clampByte(y - GREEN_CB * cb - GREEN_CR * cr);
    const blue = clampByte(y + BLUE_CB * cb);
    if (outputComponents === 3) {
      output[offset] = red;
      output[offset + 1] = green;
      output[offset + 2] = blue;
      continue;
    }
    output[offset] = MAX_CHANNEL - red;
    output[offset + 1] = MAX_CHANNEL - green;
    output[offset + 2] = MAX_CHANNEL - blue;
    output[offset + 3] = fourth?.[fourthBase + (fourthMap?.[x] ?? 0)] ?? 0;
  }
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= MAX_CHANNEL) return MAX_CHANNEL;
  return Math.round(value);
}
