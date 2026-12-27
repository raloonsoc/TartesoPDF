import { ImageError } from './image-error.ts';
import { BLOCK_SIDE } from './jpeg-coefficients.ts';
import { idctBlock, idctReducedBlock } from './jpeg-idct.ts';
import type { JpegScale } from './jpeg-scale.ts';
import { BLOCK_AREA } from './jpeg-scan-common.ts';
import type { JpegFrame } from './jpeg-types.ts';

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

export function createJpegRowBuffers(frame: JpegFrame, scale: JpegScale): JpegRowBuffers {
  const buffers: Uint8Array[] = [];
  let totalBytes = 0;
  for (const [index, component] of frame.components.entries()) {
    const stride = component.blocksWide * (scale.shapes[index]?.pointsX ?? BLOCK_SIDE);
    const rows = (scale.shapes[index]?.pointsY ?? BLOCK_SIDE) * component.v;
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
      const shape = scale.shapes[componentIndex];
      if (component === undefined || destination === undefined || shape === undefined) {
        throw new ImageError('Componente JPEG inexistente al dibujar');
      }
      if (blockX < 0 || blockX >= component.blocksWide) return;
      if (blockRowInMcu < 0 || blockRowInMcu >= component.v) return;
      const { pointsX, pointsY } = shape;
      const stride = component.blocksWide * pointsX;
      const x = blockX * pointsX;
      const y = blockRowInMcu * pointsY;
      if (pointsX * pointsY === BLOCK_AREA) {
        idctBlock(coefficients, offset, quantization, destination, stride, x, y);
        return;
      }
      idctReducedBlock(
        coefficients,
        offset,
        quantization,
        pointsX,
        pointsY,
        destination,
        stride,
        x,
        y,
      );
    },
  };
}

export function* generateJpegRows(
  frame: JpegFrame,
  buffers: JpegRowBuffers,
  scale: JpegScale,
  fillMcuRow: (mcuRow: number) => void,
): Generator<Uint8Array, void, void> {
  const horizontalMaps = createHorizontalMaps(frame, scale);
  const rowSpan = scale.points * frame.maxV;
  const rowOffsets = createRowOffsets(frame, scale, rowSpan);
  for (let mcuRow = 0; mcuRow < frame.mcuRows; mcuRow++) {
    fillMcuRow(mcuRow);
    for (let localRow = 0; localRow < rowSpan; localRow++) {
      const globalRow = mcuRow * rowSpan + localRow;
      if (globalRow >= scale.height) return;
      yield convertRow(frame, scale.width, buffers, localRow, horizontalMaps, rowOffsets);
    }
  }
}

function createHorizontalMaps(frame: JpegFrame, scale: JpegScale): readonly Uint32Array[] {
  return frame.components.map((component, index) => {
    const samples = component.h * (scale.shapes[index]?.pointsX ?? BLOCK_SIDE);
    const map = new Uint32Array(scale.width);
    for (let x = 0; x < scale.width; x++) {
      map[x] = Math.floor((x * samples) / (frame.maxH * scale.points));
    }
    return map;
  });
}

function createRowOffsets(
  frame: JpegFrame,
  scale: JpegScale,
  rowSpan: number,
): readonly Uint32Array[] {
  return frame.components.map((component, index) => {
    const shape = scale.shapes[index];
    const stride = component.blocksWide * (shape?.pointsX ?? BLOCK_SIDE);
    const samples = component.v * (shape?.pointsY ?? BLOCK_SIDE);
    const map = new Uint32Array(rowSpan);
    for (let row = 0; row < rowSpan; row++) {
      map[row] = Math.floor((row * samples) / (frame.maxV * scale.points)) * stride;
    }
    return map;
  });
}

function convertRow(
  frame: JpegFrame,
  width: number,
  buffers: JpegRowBuffers,
  localRow: number,
  horizontalMaps: readonly Uint32Array[],
  rowOffsets: readonly Uint32Array[],
): Uint8Array {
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
