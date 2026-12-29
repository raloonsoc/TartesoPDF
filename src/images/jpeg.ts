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
import type { ImageExtent } from './image-extent.ts';
import { allocateCoefficients, type CoefficientPlane, storeBlock } from './jpeg-coefficients.ts';
import { decodeProgressiveScan } from './jpeg-progressive-scan.ts';
import { type JpegModule, openJpegModule } from './jpeg-module.ts';
import { createJpegRowBuffers, generateJpegRows, type JpegRowBuffers } from './jpeg-rows.ts';
import {
  averagedScale,
  chooseJpegScale,
  fullScale,
  type JpegReduction,
  type JpegScale,
} from './jpeg-scale.ts';
import { iterateBaselineBlocks } from './jpeg-scan.ts';
import { checkedBlockCount } from './jpeg-scan-common.ts';
import type { DecodeBudget, JpegFrame, JpegScan, JpegTables } from './jpeg-types.ts';
import { MAX_JPEG_SCANS, MAX_JPEG_SEGMENTS } from './image-limits.ts';

const EOI = 0xd9;
const SOI = 0xd8;
const SOS = 0xda;
const APP14 = 0xee;
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

export type JpegImage = {
  readonly width: number;
  readonly height: number;
  readonly components: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly extent: ImageExtent | undefined;
  rows(): Iterator<Uint8Array>;
  averaged(halvings: number): JpegImage | undefined;
};

export function decodeJpeg(
  data: Uint8Array,
  colorTransform?: 0 | 1,
  reduction: JpegReduction = {},
): JpegImage {
  const header = parseJpegHeader(data);
  const { frame } = header;
  if (frame.adobeTransform === undefined && colorTransform !== undefined) {
    frame.adobeTransform =
      colorTransform === 1 && frame.components.length === 4 ? 2 : colorTransform;
  }
  const streamable = isStreamableBaseline(frame, header.firstScan);
  const scale = streamable ? fullScale(frame) : chooseJpegScale(frame, reduction);
  return imageAt(data, header, scale, streamable);
}

function imageAt(
  data: Uint8Array,
  header: ParsedJpegHeader,
  scale: JpegScale,
  streamable: boolean,
): JpegImage {
  const { frame } = header;
  return {
    width: scale.width,
    height: scale.height,
    sourceWidth: frame.width,
    sourceHeight: frame.height,
    extent: scale.extent,
    components: frame.components.length,
    rows() {
      if (streamable) return streamBaseline(data, header, scale);
      return streamCoefficients(data, header, scale);
    },
    averaged(halvings) {
      const reduced = streamable ? averagedScale(frame, halvings) : undefined;
      return reduced === undefined ? undefined : imageAt(data, header, reduced, streamable);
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
  scale: JpegScale,
): Generator<Uint8Array, void, void> {
  validateQuantizationTables(header.frame, header.tables);
  checkedBlockCount(header.firstScan, header.frame);
  const module = openJpegModule(data, header, scale);
  try {
    yield* baselineRows(data, header, scale, module);
  } finally {
    module?.release();
  }
}

function baselineRows(
  data: Uint8Array,
  header: ParsedJpegHeader,
  scale: JpegScale,
  module: JpegModule | undefined,
): Generator<Uint8Array, void, void> {
  const { frame } = header;
  const buffers = createJpegRowBuffers(frame, scale, 'averaged', module);
  let fillRow: ((mcuRow: number) => void) | undefined;
  return generateJpegRows(frame, buffers, scale, (mcuRow) => {
    if (fillRow === undefined) {
      if (module?.decodeRow()) return;
      fillRow = baselineRowFiller(data, header, buffers);
      for (let row = 0; row < mcuRow; row++) fillRow(row);
    }
    fillRow(mcuRow);
  });
}

function baselineRowFiller(
  data: Uint8Array,
  header: ParsedJpegHeader,
  buffers: JpegRowBuffers,
): (mcuRow: number) => void {
  const { frame, tables, firstScan: scan } = header;
  const entropy = createEntropyState(data, scan.dataStart);
  const blocks = iterateBaselineBlocks(scan, frame, tables, entropy);
  const blocksPerMcu = countBlocksPerMcu(scan, frame);
  const blocksPerRow = frame.mcuCols * blocksPerMcu;
  const interleaved = scan.components.length > 1;
  return (mcuRow) => {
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
  };
}

function* streamCoefficients(
  data: Uint8Array,
  header: ParsedJpegHeader,
  scale: JpegScale,
): Generator<Uint8Array, void, void> {
  const { frame, tables } = header;
  const coefficients = allocateCoefficients(frame, scale.shapes);
  decodeAllScans(data, header, coefficients);
  validateQuantizationTables(frame, tables);
  const buffers = createJpegRowBuffers(frame, scale, 'truncated');
  yield* generateJpegRows(frame, buffers, scale, (mcuRow) => {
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
          const offset = (blockY * stride + blockX) * target.pointsX * target.pointsY;
          buffers.putBlock(
            componentIndex,
            blockX,
            localBlockRow,
            target.values,
            offset,
            quantization,
          );
        }
      }
    }
  });
}

function decodeAllScans(
  data: Uint8Array,
  header: ParsedJpegHeader,
  coefficients: readonly CoefficientPlane[],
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
          storeBlock(
            target,
            block.blockY * component.paddedBlocksWide + block.blockX,
            block.coefficients,
          );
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
