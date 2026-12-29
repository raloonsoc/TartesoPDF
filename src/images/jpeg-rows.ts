import { ImageError } from './image-error.ts';
import { chooseChromaLayout, type ChromaLayout, convertYcc } from './jpeg-color.ts';
import { BLOCK_SIDE } from './jpeg-coefficients.ts';
import { idctAveragedBlock, idctBlock, idctReducedBlock } from './jpeg-idct.ts';
import type { JpegModule } from './jpeg-module.ts';
import type { JpegScale } from './jpeg-scale.ts';
import { BLOCK_AREA } from './jpeg-scan-common.ts';
import type { JpegFrame } from './jpeg-types.ts';

const MAX_ROW_BUFFER_BYTES = 256 * 1024 * 1024;
const MAX_CHANNEL = 255;

type BlockReduction = 'averaged' | 'truncated';

export type JpegRowBuffers = {
  readonly frame: JpegFrame;
  readonly buffers: readonly Uint8Array[];
  readonly module: JpegModule | undefined;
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

export function createJpegRowBuffers(
  frame: JpegFrame,
  scale: JpegScale,
  reduction: BlockReduction,
  module?: JpegModule,
): JpegRowBuffers {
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
    buffers.push(module?.planes[index] ?? new Uint8Array(size));
  }
  return {
    frame,
    buffers,
    module,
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
      if (reduction === 'averaged') {
        idctAveragedBlock(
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
  const layout = chromaLayoutOf(horizontalMaps);
  for (let mcuRow = 0; mcuRow < frame.mcuRows; mcuRow++) {
    fillMcuRow(mcuRow);
    for (let localRow = 0; localRow < rowSpan; localRow++) {
      const globalRow = mcuRow * rowSpan + localRow;
      if (globalRow >= scale.height) return;
      yield convertRow(frame, scale.width, buffers, localRow, horizontalMaps, rowOffsets, layout);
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

function chromaLayoutOf(maps: readonly Uint32Array[]): ChromaLayout | undefined {
  const [luma, blue, red] = maps;
  if (luma === undefined || blue === undefined || red === undefined) return undefined;
  return chooseChromaLayout(luma, blue, red);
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
  layout: ChromaLayout | undefined,
): Uint8Array {
  const count = frame.components.length;
  if (count === 1)
    return convertGrayRow(width, buffers.buffers[0], horizontalMaps[0], rowOffsets[0], localRow);
  if (count === 3) {
    const { module } = buffers;
    if (module !== undefined && !isRgbFrame(frame) && isRegular(layout)) {
      return module.convertRow(
        rowOffsets[0]?.[localRow] ?? 0,
        rowOffsets[1]?.[localRow] ?? 0,
        rowOffsets[2]?.[localRow] ?? 0,
        layout.kind === 'halved',
      );
    }
    const output = new Uint8Array(width * 3);
    if (isRgbFrame(frame)) {
      convertRgbRow(width, output, buffers.buffers, horizontalMaps, rowOffsets, localRow);
    } else if (layout !== undefined) {
      convertYccRow(output, buffers.buffers, layout, rowOffsets, localRow, 3);
    }
    return output;
  }
  const { module } = buffers;
  const isInkFrame = frame.adobeTransform === 2;
  if (module !== undefined && isInkFrame && isRegular(layout) && hasWholeBlack(frame)) {
    return module.convertInkRow(
      rowOffsets[0]?.[localRow] ?? 0,
      rowOffsets[1]?.[localRow] ?? 0,
      rowOffsets[2]?.[localRow] ?? 0,
      rowOffsets[3]?.[localRow] ?? 0,
      layout.kind === 'halved',
    );
  }
  const output = new Uint8Array(width * 4);
  if (isInkFrame && layout !== undefined) {
    convertYccRow(output, buffers.buffers, layout, rowOffsets, localRow, 4);
    const base = rowOffsets[3]?.[localRow] ?? 0;
    complementWithBlack(output, buffers.buffers[3], horizontalMaps[3], base);
  } else {
    convertRaw4Row(width, output, buffers.buffers, horizontalMaps, rowOffsets, localRow);
  }
  return output;
}

function isRegular(
  layout: ChromaLayout | undefined,
): layout is Exclude<ChromaLayout, { kind: 'mapped' }> {
  return layout !== undefined && layout.kind !== 'mapped';
}

function hasWholeBlack(frame: JpegFrame): boolean {
  return frame.components[3]?.h === frame.maxH;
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
  output: Uint8Array,
  buffers: readonly Uint8Array[],
  layout: ChromaLayout,
  rowOffsets: readonly Uint32Array[],
  localRow: number,
  step: 3 | 4,
): void {
  const luma = buffers[0];
  const blueChroma = buffers[1];
  const redChroma = buffers[2];
  if (luma === undefined || blueChroma === undefined || redChroma === undefined) return;
  convertYcc(
    output,
    step,
    layout,
    luma,
    rowOffsets[0]?.[localRow] ?? 0,
    blueChroma,
    rowOffsets[1]?.[localRow] ?? 0,
    redChroma,
    rowOffsets[2]?.[localRow] ?? 0,
  );
}

function complementWithBlack(
  output: Uint8Array,
  black: Uint8Array | undefined,
  blackMap: Uint32Array | undefined,
  base: number,
): void {
  const width = output.length / 4;
  for (let x = 0; x < width; x++) {
    const offset = 4 * x;
    output[offset] = MAX_CHANNEL - (output[offset] ?? 0);
    output[offset + 1] = MAX_CHANNEL - (output[offset + 1] ?? 0);
    output[offset + 2] = MAX_CHANNEL - (output[offset + 2] ?? 0);
  }
  if (black === undefined || blackMap === undefined) return;
  for (let x = 0; x < width; x++) output[4 * x + 3] = black[base + (blackMap[x] ?? 0)] ?? 0;
}
