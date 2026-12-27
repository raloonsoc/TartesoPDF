import { ImageError } from './image-error.ts';
import {
  alignEntropy,
  consumeRestartMarker,
  type EntropyState,
  receiveExtended,
} from './jpeg-entropy.ts';
import { type HuffmanTable, decodeHuffman } from './jpeg-huffman.ts';
import {
  BLOCK_AREA,
  ZIGZAG,
  blockCountForScan,
  checkBudget,
  requireTable,
} from './jpeg-scan-common.ts';
import type { BaselineBlock, DecodeBudget, JpegFrame, JpegScan, JpegTables } from './jpeg-types.ts';
import { MAX_JPEG_BLOCKS } from './image-limits.ts';

export function* iterateBaselineBlocks(
  scan: JpegScan,
  frame: JpegFrame,
  tables: JpegTables,
  state: EntropyState,
  budget?: DecodeBudget,
): Generator<BaselineBlock, void, void> {
  const interleaved = scan.components.length > 1;
  const single = scan.components[0];
  if (!interleaved && single === undefined) throw new ImageError('Scan JPEG sin componentes');
  const singleComponent =
    single === undefined ? undefined : frame.components[single.componentIndex];
  const mcuCols = interleaved ? frame.mcuCols : (singleComponent?.blocksWide ?? 0);
  const mcuRows = interleaved ? frame.mcuRows : (singleComponent?.blocksHigh ?? 0);
  const totalMcus = mcuCols * mcuRows;
  if (totalMcus <= 0) return;
  const totalBlocks = totalMcus * blockCountForScan(scan, frame, interleaved);
  checkBudget(totalBlocks);
  if (budget !== undefined) {
    budget.blocks += totalBlocks;
    if (budget.blocks > MAX_JPEG_BLOCKS) {
      throw new ImageError('Trabajo de decodificación JPEG excesivo');
    }
  }
  const predictors = new Int32Array(frame.components.length);
  const coefficients = new Int16Array(BLOCK_AREA);
  const interval = tables.restartInterval;
  const restartState = { predictors };
  if (interval > 0) {
    for (let mcuIndex = 0; mcuIndex < totalMcus; mcuIndex++) {
      maybeRestart(state, interval, mcuIndex, restartState);
      const mcuX = mcuIndex % mcuCols;
      const mcuY = Math.floor(mcuIndex / mcuCols);
      yield* decodeMcuBlocks(
        scan,
        frame,
        tables,
        state,
        coefficients,
        predictors,
        interleaved,
        mcuX,
        mcuY,
      );
    }
  } else {
    for (let mcuIndex = 0; mcuIndex < totalMcus; mcuIndex++) {
      const mcuX = mcuIndex % mcuCols;
      const mcuY = Math.floor(mcuIndex / mcuCols);
      yield* decodeMcuBlocks(
        scan,
        frame,
        tables,
        state,
        coefficients,
        predictors,
        interleaved,
        mcuX,
        mcuY,
      );
    }
  }
  alignEntropy(state);
}

type RestartState = {
  readonly predictors: Int32Array;
};

function maybeRestart(
  state: EntropyState,
  interval: number,
  mcuIndex: number,
  restart: RestartState,
): void {
  if (mcuIndex === 0 || mcuIndex % interval !== 0) return;
  consumeRestartMarker(state);
  restart.predictors.fill(0);
}

function* decodeMcuBlocks(
  scan: JpegScan,
  frame: JpegFrame,
  tables: JpegTables,
  state: EntropyState,
  coefficients: Int16Array,
  predictors: Int32Array,
  interleaved: boolean,
  mcuX: number,
  mcuY: number,
): Generator<BaselineBlock, void, void> {
  if (!interleaved) {
    const scanComponent = scan.components[0];
    if (scanComponent === undefined) throw new ImageError('Scan JPEG sin componentes');
    decodeBaselineBlock(
      scanComponent,
      frame,
      tables,
      state,
      coefficients,
      predictors,
      scanComponent.componentIndex,
    );
    yield {
      componentIndex: scanComponent.componentIndex,
      blockX: mcuX,
      blockY: mcuY,
      coefficients,
    };
    return;
  }
  for (const scanComponent of scan.components) {
    const component = frame.components[scanComponent.componentIndex];
    if (component === undefined) throw new ImageError('Componente JPEG inexistente');
    for (let vertical = 0; vertical < component.v; vertical++) {
      for (let horizontal = 0; horizontal < component.h; horizontal++) {
        decodeBaselineBlock(
          scanComponent,
          frame,
          tables,
          state,
          coefficients,
          predictors,
          scanComponent.componentIndex,
        );
        yield {
          componentIndex: scanComponent.componentIndex,
          blockX: mcuX * component.h + horizontal,
          blockY: mcuY * component.v + vertical,
          coefficients,
        };
      }
    }
  }
}

function decodeBaselineBlock(
  scanComponent: {
    readonly dcTable: number;
    readonly acTable: number;
  },
  frame: JpegFrame,
  tables: JpegTables,
  state: EntropyState,
  coefficients: Int16Array,
  predictors: Int32Array,
  componentIndex: number,
): void {
  const dcTable = requireTable(tables.dc[scanComponent.dcTable], 'DC');
  const acTable = requireTable(tables.ac[scanComponent.acTable], 'AC');
  if (frame.components[componentIndex] === undefined)
    throw new ImageError('Componente JPEG inexistente');
  coefficients.fill(0);
  const dcCategory = decodeHuffman(state, dcTable);
  if (dcCategory > 16) throw new ImageError('Categoría DC de JPEG inválida');
  const dcDifference = receiveExtended(state, dcCategory);
  const predictor = (predictors[componentIndex] ?? 0) + dcDifference;
  if (predictor < -32_768 || predictor > 32_767) {
    throw new ImageError('Predictor DC de JPEG fuera de rango');
  }
  predictors[componentIndex] = predictor;
  coefficients[0] = predictor;
  decodeBaselineAc(state, acTable, coefficients);
}

function decodeBaselineAc(
  state: EntropyState,
  acTable: HuffmanTable,
  coefficients: Int16Array,
): void {
  let index = 1;
  while (index <= 63) {
    const symbol = decodeHuffman(state, acTable);
    const run = symbol >> 4;
    const size = symbol & 15;
    if (size === 0) {
      if (run === 15) {
        index += 16;
        continue;
      }
      return;
    }
    index += run;
    if (index > 63) throw new ImageError('Coeficiente AC de JPEG fuera del bloque');
    coefficients[ZIGZAG[index] ?? 0] = receiveExtended(state, size);
    index += 1;
  }
}
