import type { HuffmanTable } from './jpeg-huffman.ts';

export type JpegComponent = {
  readonly id: number;
  readonly h: number;
  readonly v: number;
  readonly quantizationId: number;
  readonly sampleWidth: number;
  readonly sampleHeight: number;
  readonly blocksWide: number;
  readonly blocksHigh: number;
  readonly paddedBlocksWide: number;
  readonly paddedBlocksHigh: number;
};

export type JpegFrame = {
  readonly progressive: boolean;
  readonly width: number;
  readonly height: number;
  readonly precision: number;
  readonly maxH: number;
  readonly maxV: number;
  readonly mcuCols: number;
  readonly mcuRows: number;
  readonly components: readonly JpegComponent[];
  adobeTransform: number | undefined;
};

export type JpegScanComponent = {
  readonly componentIndex: number;
  readonly dcTable: number;
  readonly acTable: number;
};

export type JpegScan = {
  readonly components: readonly JpegScanComponent[];
  readonly spectralStart: number;
  readonly spectralEnd: number;
  readonly approximationHigh: number;
  readonly approximationLow: number;
  readonly dataStart: number;
};

export type JpegTables = {
  readonly quantization: (Uint16Array | undefined)[];
  readonly dc: (HuffmanTable | undefined)[];
  readonly ac: (HuffmanTable | undefined)[];
  restartInterval: number;
};

export type DecodeBudget = {
  blocks: number;
};

export type BaselineBlock = {
  readonly componentIndex: number;
  readonly blockX: number;
  readonly blockY: number;
  readonly coefficients: Int16Array;
};
