import { ImageError } from './image-error.ts';
import type { HuffmanTable } from './jpeg-huffman.ts';
import type { JpegFrame, JpegScan } from './jpeg-types.ts';
import { MAX_JPEG_BLOCKS } from './image-limits.ts';

export const BLOCK_AREA = 64;
export const ZIGZAG = Uint8Array.from([
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
  13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52,
  45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
]);

export function blockNumber(
  component: JpegFrame['components'][number],
  blockX: number,
  blockY: number,
): number {
  if (
    blockX < 0 ||
    blockY < 0 ||
    blockX >= component.paddedBlocksWide ||
    blockY >= component.paddedBlocksHigh
  ) {
    throw new ImageError('Bloque JPEG fuera de la rejilla');
  }
  return blockY * component.paddedBlocksWide + blockX;
}

export function requireTable(table: HuffmanTable | undefined, kind: string): HuffmanTable {
  if (table === undefined) throw new ImageError(`Falta la tabla Huffman ${kind} en el JPEG`);
  return table;
}

export function checkBudget(blocks: number): void {
  if (!Number.isSafeInteger(blocks) || blocks > MAX_JPEG_BLOCKS) {
    throw new ImageError('Trabajo de decodificación JPEG excesivo');
  }
}

export function checkedBlockCount(scan: JpegScan, frame: JpegFrame): number {
  const interleaved = scan.components.length > 1;
  const single = frame.components[scan.components[0]?.componentIndex ?? -1];
  const mcus = interleaved
    ? frame.mcuCols * frame.mcuRows
    : (single?.blocksWide ?? 0) * (single?.blocksHigh ?? 0);
  const blocks = mcus * blockCountForScan(scan, frame, interleaved);
  checkBudget(blocks);
  return blocks;
}

export function blockCountForScan(scan: JpegScan, frame: JpegFrame, interleaved: boolean): number {
  if (!interleaved) return 1;
  let count = 0;
  for (const scanComponent of scan.components) {
    const component = frame.components[scanComponent.componentIndex];
    if (component === undefined) throw new ImageError('Componente JPEG inexistente');
    count += component.h * component.v;
  }
  return count;
}
