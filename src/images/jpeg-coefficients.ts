import { ImageError } from './image-error.ts';
import { MAX_JPEG_COEFFICIENTS } from './image-limits.ts';
import { BLOCK_AREA, ZIGZAG } from './jpeg-scan-common.ts';
import type { JpegFrame } from './jpeg-types.ts';

export type BlockShape = {
  readonly pointsX: number;
  readonly pointsY: number;
};

export type CoefficientPlane = BlockShape & {
  readonly values: Int16Array;
  readonly nonzero: Uint32Array | undefined;
  readonly slots: Int8Array;
};

export const BLOCK_SIDE = 8;
const MASK_WORDS = 2;
const MAX_COEFFICIENT_BYTES = MAX_JPEG_COEFFICIENTS * Int16Array.BYTES_PER_ELEMENT;

export function coefficientBytes(frame: JpegFrame, shapes: readonly BlockShape[]): number {
  let total = 0;
  for (let index = 0; index < frame.components.length; index++) {
    const component = frame.components[index];
    const shape = shapes[index];
    if (component === undefined || shape === undefined) continue;
    const blocks = component.paddedBlocksWide * component.paddedBlocksHigh;
    if (!Number.isSafeInteger(blocks)) throw new ImageError('Rejilla de bloques JPEG desbordada');
    const area = shape.pointsX * shape.pointsY;
    const mask = area < BLOCK_AREA ? MASK_WORDS * Uint32Array.BYTES_PER_ELEMENT : 0;
    total += blocks * (area * Int16Array.BYTES_PER_ELEMENT + mask);
  }
  return total;
}

export function fitsCoefficientLimit(bytes: number): boolean {
  return Number.isSafeInteger(bytes) && bytes <= MAX_COEFFICIENT_BYTES;
}

export function allocateCoefficients(
  frame: JpegFrame,
  shapes: readonly BlockShape[],
): CoefficientPlane[] {
  if (!fitsCoefficientLimit(coefficientBytes(frame, shapes))) {
    throw new ImageError('El JPEG progresivo supera el límite de coeficientes');
  }
  return frame.components.map((component, index) => {
    const { pointsX, pointsY } = shapes[index] ?? { pointsX: BLOCK_SIDE, pointsY: BLOCK_SIDE };
    const blocks = component.paddedBlocksWide * component.paddedBlocksHigh;
    const area = pointsX * pointsY;
    const slots = new Int8Array(BLOCK_AREA);
    for (let k = 0; k < BLOCK_AREA; k++) {
      const natural = ZIGZAG[k] ?? 0;
      const column = natural % BLOCK_SIDE;
      const row = Math.floor(natural / BLOCK_SIDE);
      slots[k] = column < pointsX && row < pointsY ? row * pointsX + column : -1;
    }
    return {
      pointsX,
      pointsY,
      values: new Int16Array(blocks * area),
      nonzero: area < BLOCK_AREA ? new Uint32Array(blocks * MASK_WORDS) : undefined,
      slots,
    };
  });
}

export function hasCoefficient(plane: CoefficientPlane, block: number, k: number): boolean {
  const { nonzero } = plane;
  if (nonzero === undefined) return plane.values[block * BLOCK_AREA + (ZIGZAG[k] ?? 0)] !== 0;
  return (((nonzero[block * MASK_WORDS + (k >> 5)] ?? 0) >>> (k & 31)) & 1) !== 0;
}

export function setCoefficient(
  plane: CoefficientPlane,
  block: number,
  k: number,
  value: number,
): void {
  const slot = plane.slots[k] ?? -1;
  if (slot >= 0) plane.values[block * plane.pointsX * plane.pointsY + slot] = value;
  const { nonzero } = plane;
  if (nonzero === undefined || value << 16 === 0) return;
  const word = block * MASK_WORDS + (k >> 5);
  nonzero[word] = (nonzero[word] ?? 0) | (1 << (k & 31));
}

export function storeBlock(plane: CoefficientPlane, block: number, source: Int16Array): void {
  const { pointsX, pointsY, values } = plane;
  const offset = block * pointsX * pointsY;
  for (let row = 0; row < pointsY; row++) {
    for (let column = 0; column < pointsX; column++) {
      values[offset + row * pointsX + column] = source[row * BLOCK_SIDE + column] ?? 0;
    }
  }
}
