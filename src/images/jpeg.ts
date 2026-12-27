import { ImageError } from './image-error.ts';
import { createEntropyState } from './jpeg-entropy.ts';
import {
  applyJpegSegment,
  parseJpegHeader,
  parseJpegScan,
  readJpegMarker,
  readJpegSegment,
  type ParsedJpegHeader,
} from './jpeg-parse.ts';
import { decodeProgressiveScan } from './jpeg-progressive-scan.ts';
import { createJpegRowBuffers, generateJpegRows } from './jpeg-rows.ts';
import { iterateBaselineBlocks } from './jpeg-scan.ts';
import type { DecodeBudget, JpegFrame, JpegScan, JpegTables } from './jpeg-types.ts';
import { MAX_JPEG_COEFFICIENTS, MAX_JPEG_SCANS, MAX_JPEG_SEGMENTS } from './image-limits.ts';

const EOI = 0xd9;
const SOI = 0xd8;
const SOS = 0xda;
const APP14 = 0xee;
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);
const BLOCK_AREA = 64;

export type JpegImage = {
  readonly width: number;
  readonly height: number;
  readonly components: number;
  rows(): Iterator<Uint8Array>;
};

export function decodeJpeg(data: Uint8Array, colorTransform?: 0 | 1): JpegImage {
  const header = parseJpegHeader(data);
  const { frame } = header;
  if (frame.adobeTransform === undefined && colorTransform !== undefined) {
    frame.adobeTransform =
      colorTransform === 1 && frame.components.length === 4 ? 2 : colorTransform;
  }
  const streamable = isStreamableBaseline(frame, header.firstScan);
  return {
    width: frame.width,
    height: frame.height,
    components: frame.components.length,
    rows() {
      if (streamable) return streamBaseline(data, header);
      return streamCoefficients(data, header);
    },
  };
}

function isStreamableBaseline(frame: JpegFrame, scan: JpegScan): boolean {
  if (frame.progressive) return false;
  if (frame.components.length === 1) {
    const component = frame.components[0];
    return (
      scan.components.length === 1 &&
      scan.components[0]?.componentIndex === 0 &&
      component?.h === 1 &&
      component.v === 1
    );
  }
  return scan.components.length === frame.components.length;
}

function* streamBaseline(
  data: Uint8Array,
  header: ParsedJpegHeader,
): Generator<Uint8Array, void, void> {
  const { frame, tables, firstScan: scan } = header;
  validateQuantizationTables(frame, tables);
  const entropy = createEntropyState(data, scan.dataStart);
  const blocks = iterateBaselineBlocks(scan, frame, tables, entropy);
  const buffers = createJpegRowBuffers(frame);
  const blocksPerMcu = countBlocksPerMcu(scan, frame);
  const blocksPerRow = frame.mcuCols * blocksPerMcu;
  const interleaved = scan.components.length > 1;
  yield* generateJpegRows(frame, buffers, (mcuRow) => {
    buffers.clear();
    for (let index = 0; index < blocksPerRow; index++) {
      const next = blocks.next();
      if (next.done) throw new ImageError('El scan JPEG termina antes de completar la imagen');
      const block = next.value;
      const component = frame.components[block.componentIndex];
      if (component === undefined) throw new ImageError('Componente JPEG inexistente');
      const localRow = interleaved ? block.blockY - mcuRow * component.v : 0;
      buffers.putBlock(
        block.componentIndex,
        block.blockX,
        localRow,
        block.coefficients,
        0,
        requireQuantization(component.quantizationId, tables),
      );
    }
  });
}

function* streamCoefficients(
  data: Uint8Array,
  header: ParsedJpegHeader,
): Generator<Uint8Array, void, void> {
  const { frame, tables } = header;
  const coefficients = allocateCoefficients(frame);
  decodeAllScans(data, header, coefficients);
  validateQuantizationTables(frame, tables);
  const buffers = createJpegRowBuffers(frame);
  yield* generateJpegRows(frame, buffers, (mcuRow) => {
    buffers.clear();
    for (let componentIndex = 0; componentIndex < frame.components.length; componentIndex++) {
      const component = frame.components[componentIndex];
      const target = coefficients[componentIndex];
      if (component === undefined || target === undefined) continue;
      const quantization = requireQuantization(component.quantizationId, tables);
      const stride = component.paddedBlocksWide;
      for (let localBlockRow = 0; localBlockRow < component.v; localBlockRow++) {
        const blockY = mcuRow * component.v + localBlockRow;
        if (blockY >= component.blocksHigh) continue;
        for (let blockX = 0; blockX < component.blocksWide; blockX++) {
          const offset = (blockY * stride + blockX) * BLOCK_AREA;
          buffers.putBlock(componentIndex, blockX, localBlockRow, target, offset, quantization);
        }
      }
    }
  });
}

function allocateCoefficients(frame: JpegFrame): Int16Array[] {
  let total = 0;
  for (const component of frame.components) {
    const blocks = component.paddedBlocksWide * component.paddedBlocksHigh;
    if (!Number.isSafeInteger(blocks)) throw new ImageError('Rejilla de bloques JPEG desbordada');
    total += blocks * BLOCK_AREA;
  }
  if (!Number.isSafeInteger(total) || total > MAX_JPEG_COEFFICIENTS) {
    throw new ImageError('El JPEG progresivo supera el límite de coeficientes');
  }
  return frame.components.map(
    (component) =>
      new Int16Array(component.paddedBlocksWide * component.paddedBlocksHigh * BLOCK_AREA),
  );
}

function decodeAllScans(
  data: Uint8Array,
  header: ParsedJpegHeader,
  coefficients: readonly Int16Array[],
): void {
  const { frame, tables } = header;
  const seenComponents = new Set<number>();
  const seenDc = new Set<number>();
  const budget: DecodeBudget = { blocks: 0 };
  let position = header.sosMarkerOffset;
  let scans = 0;
  let segments = 0;
  let sawEoi = false;
  for (;;) {
    segments += 1;
    if (segments > MAX_JPEG_SEGMENTS) throw new ImageError('Demasiados segmentos en el JPEG');
    const { marker, after } = readJpegMarker(data, position);
    if (marker === EOI) {
      sawEoi = true;
      break;
    }
    if (marker === SOI) throw new ImageError('SOI inesperado dentro del JPEG');
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      position = after;
      continue;
    }
    const { payload, next } = readJpegSegment(data, after);
    if (marker === SOS) {
      scans += 1;
      if (scans > MAX_JPEG_SCANS) throw new ImageError('El JPEG supera el tope de scans');
      const scan = parseJpegScan(payload, frame, next);
      const state = createEntropyState(data, scan.dataStart);
      if (frame.progressive) {
        decodeProgressiveScan(scan, frame, tables, state, coefficients, budget);
        if (scan.spectralStart === 0) {
          for (const item of scan.components) seenDc.add(item.componentIndex);
        }
      } else {
        const blocks = iterateBaselineBlocks(scan, frame, tables, state, budget);
        for (let item = blocks.next(); !item.done; item = blocks.next()) {
          const block = item.value;
          const component = frame.components[block.componentIndex];
          const target = coefficients[block.componentIndex];
          if (component === undefined || target === undefined) {
            throw new ImageError('Componente JPEG inexistente');
          }
          if (
            block.blockX < 0 ||
            block.blockY < 0 ||
            block.blockX >= component.paddedBlocksWide ||
            block.blockY >= component.paddedBlocksHigh
          ) {
            throw new ImageError('Bloque JPEG fuera de la rejilla');
          }
          const offset = (block.blockY * component.paddedBlocksWide + block.blockX) * BLOCK_AREA;
          for (let index = 0; index < BLOCK_AREA; index++) {
            target[offset + index] = block.coefficients[index] ?? 0;
          }
        }
      }
      for (const item of scan.components) seenComponents.add(item.componentIndex);
      position = state.position;
      continue;
    }
    if (SOF_MARKERS.has(marker)) throw new ImageError('El JPEG tiene más de un frame');
    const transform = applyJpegSegment(marker, payload, tables);
    if (marker === APP14 && transform !== undefined) frame.adobeTransform = transform;
    position = next;
  }
  if (!sawEoi) throw new ImageError('El JPEG no termina con EOI');
  for (let index = 0; index < frame.components.length; index++) {
    if (!seenComponents.has(index)) {
      throw new ImageError('El JPEG no contiene datos para todos sus componentes');
    }
    if (frame.progressive && !seenDc.has(index)) {
      throw new ImageError('El JPEG progresivo no contiene el scan DC de todos sus componentes');
    }
  }
}

function countBlocksPerMcu(scan: JpegScan, frame: JpegFrame): number {
  if (scan.components.length === 1) return 1;
  let count = 0;
  for (const item of scan.components) {
    const component = frame.components[item.componentIndex];
    if (component === undefined) throw new ImageError('Componente JPEG inexistente');
    count += component.h * component.v;
  }
  return count;
}

function validateQuantizationTables(frame: JpegFrame, tables: JpegTables): void {
  for (const component of frame.components) requireQuantization(component.quantizationId, tables);
}

function requireQuantization(id: number, tables: JpegTables): Uint16Array {
  const table = tables.quantization[id];
  if (table === undefined) throw new ImageError(`Falta la tabla de cuantización ${id} en el JPEG`);
  return table;
}
