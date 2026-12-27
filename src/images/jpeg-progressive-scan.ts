import { ImageError } from './image-error.ts';
import {
  alignEntropy,
  consumeRestartMarker,
  type EntropyState,
  readEntropyBit,
  readEntropyBits,
  receiveExtended,
} from './jpeg-entropy.ts';
import { type HuffmanTable, decodeHuffman } from './jpeg-huffman.ts';
import {
  type CoefficientPlane,
  hasCoefficient,
  setCoefficient,
} from './jpeg-coefficients.ts';
import {
  blockCountForScan,
  blockNumber,
  checkBudget,
  requireTable,
} from './jpeg-scan-common.ts';
import type { DecodeBudget, JpegFrame, JpegScan, JpegTables } from './jpeg-types.ts';
import { MAX_JPEG_BLOCKS } from './image-limits.ts';

export function decodeProgressiveScan(
  scan: JpegScan,
  frame: JpegFrame,
  tables: JpegTables,
  state: EntropyState,
  planes: readonly CoefficientPlane[],
  budget: DecodeBudget,
): void {
  const scanComponent = scan.components[0];
  if (scanComponent === undefined) throw new ImageError('Scan JPEG sin componentes');
  if (scan.spectralStart === 0) {
    decodeProgressiveDcScan(scan, frame, tables, state, planes, budget);
    return;
  }
  if (scan.components.length !== 1) {
    throw new ImageError('Un scan AC progresivo debe tener un solo componente');
  }
  const component = frame.components[scanComponent.componentIndex];
  const plane = planes[scanComponent.componentIndex];
  if (component === undefined || plane === undefined)
    throw new ImageError('Componente JPEG inexistente');
  const acTable = requireTable(tables.ac[scanComponent.acTable], 'AC');
  const eobRun = { value: 0 };
  forEachScanBlock(
    scan,
    frame,
    state,
    tables.restartInterval,
    budget,
    (_ci, blockX, blockY) => {
      const block = blockNumber(component, blockX, blockY);
      if (scan.approximationHigh === 0) {
        decodeAcFirst(
          state,
          acTable,
          plane,
          block,
          scan.spectralStart,
          scan.spectralEnd,
          scan.approximationLow,
          eobRun,
        );
        return;
      }
      decodeAcRefine(
        state,
        acTable,
        plane,
        block,
        scan.spectralStart,
        scan.spectralEnd,
        scan.approximationLow,
        eobRun,
      );
    },
    () => {
      eobRun.value = 0;
    },
  );
}

function decodeProgressiveDcScan(
  scan: JpegScan,
  frame: JpegFrame,
  tables: JpegTables,
  state: EntropyState,
  planes: readonly CoefficientPlane[],
  budget: DecodeBudget,
): void {
  const predictors = new Int32Array(frame.components.length);
  const dcTables = new Int32Array(frame.components.length).fill(-1);
  for (const item of scan.components) dcTables[item.componentIndex] = item.dcTable;
  forEachScanBlock(
    scan,
    frame,
    state,
    tables.restartInterval,
    budget,
    (componentIndex, blockX, blockY) => {
      const component = frame.components[componentIndex];
      const plane = planes[componentIndex];
      if (component === undefined || plane === undefined)
        throw new ImageError('Componente JPEG inexistente');
      const { values } = plane;
      const offset = blockNumber(component, blockX, blockY) * plane.pointsX * plane.pointsY;
      if (scan.approximationHigh === 0) {
        const dcTable = dcTables[componentIndex] ?? -1;
        if (dcTable < 0) throw new ImageError('Componente JPEG fuera del scan');
        const table = requireTable(tables.dc[dcTable], 'DC');
        const category = decodeHuffman(state, table);
        if (category > 16) throw new ImageError('Categoría DC progresiva inválida');
        const difference = receiveExtended(state, category);
        const predictor = (predictors[componentIndex] ?? 0) + difference;
        predictors[componentIndex] = predictor;
        const value = predictor * (1 << scan.approximationLow);
        if (value < -32_768 || value > 32_767)
          throw new ImageError('Coeficiente DC progresivo fuera de rango');
        values[offset] = value;
        return;
      }
      if (readEntropyBit(state) === 1) {
        values[offset] = (values[offset] ?? 0) | (1 << scan.approximationLow);
      }
    },
    () => {
      predictors.fill(0);
    },
  );
}

function decodeAcFirst(
  state: EntropyState,
  acTable: HuffmanTable,
  plane: CoefficientPlane,
  block: number,
  spectralStart: number,
  spectralEnd: number,
  approximationLow: number,
  eobRun: { value: number },
): void {
  if (eobRun.value > 0) {
    eobRun.value -= 1;
    return;
  }
  let index = spectralStart;
  while (index <= spectralEnd) {
    const symbol = decodeHuffman(state, acTable);
    const run = symbol >> 4;
    const size = symbol & 15;
    if (size === 0) {
      if (run === 15) {
        index += 16;
        continue;
      }
      eobRun.value = readEobRun(state, run);
      return;
    }
    index += run;
    if (index > spectralEnd) throw new ImageError('Coeficiente AC de JPEG fuera del bloque');
    const value = receiveExtended(state, size);
    setCoefficient(plane, block, index, value * (1 << approximationLow));
    index += 1;
  }
}

function decodeAcRefine(
  state: EntropyState,
  acTable: HuffmanTable,
  plane: CoefficientPlane,
  block: number,
  spectralStart: number,
  spectralEnd: number,
  approximationLow: number,
  eobRun: { value: number },
): void {
  const positive = 1 << approximationLow;
  const negative = -positive;
  if (eobRun.value > 0) {
    refineRange(state, plane, block, spectralStart, spectralEnd, positive);
    eobRun.value -= 1;
    return;
  }
  let index = spectralStart;
  while (index <= spectralEnd) {
    const symbol = decodeHuffman(state, acTable);
    const run = symbol >> 4;
    const size = symbol & 15;
    if (size === 0) {
      if (run !== 15) {
        eobRun.value = readEobRun(state, run);
        refineRange(state, plane, block, index, spectralEnd, positive);
        return;
      }
      let zeros = 16;
      while (index <= spectralEnd && zeros > 0) {
        if (hasCoefficient(plane, block, index)) {
          refineCoefficient(state, plane, block, index, positive);
        } else {
          zeros -= 1;
        }
        index += 1;
      }
      continue;
    }
    if (size !== 1) throw new ImageError('Símbolo AC de refinamiento progresivo inválido');
    const positiveSign = readEntropyBit(state) === 1;
    let remainingZeros = run;
    let placed = false;
    while (index <= spectralEnd) {
      if (hasCoefficient(plane, block, index)) {
        refineCoefficient(state, plane, block, index, positive);
        index += 1;
        continue;
      }
      if (remainingZeros > 0) {
        remainingZeros -= 1;
        index += 1;
        continue;
      }
      setCoefficient(plane, block, index, positiveSign ? positive : negative);
      index += 1;
      placed = true;
      break;
    }
    if (!placed) throw new ImageError('Coeficiente AC de refinamiento sin posición');
  }
}

function readEobRun(state: EntropyState, run: number): number {
  const total = (1 << run) + (run > 0 ? readEntropyBits(state, run) : 0);
  return total - 1;
}

function refineRange(
  state: EntropyState,
  plane: CoefficientPlane,
  block: number,
  start: number,
  end: number,
  positive: number,
): void {
  for (let index = start; index <= end; index++) {
    if (hasCoefficient(plane, block, index)) {
      refineCoefficient(state, plane, block, index, positive);
    }
  }
}

function refineCoefficient(
  state: EntropyState,
  plane: CoefficientPlane,
  block: number,
  index: number,
  positive: number,
): void {
  if (readEntropyBit(state) === 0) return;
  const slot = plane.slots[index] ?? -1;
  if (slot < 0) return;
  const offset = block * plane.pointsX * plane.pointsY + slot;
  const value = plane.values[offset] ?? 0;
  if ((value & positive) !== 0) return;
  plane.values[offset] = value + (value > 0 ? positive : -positive);
}

function forEachScanBlock(
  scan: JpegScan,
  frame: JpegFrame,
  state: EntropyState,
  interval: number,
  budget: DecodeBudget,
  onBlock: (componentIndex: number, blockX: number, blockY: number) => void,
  onRestart: () => void,
): void {
  const interleaved = scan.components.length > 1;
  const single = scan.components[0];
  if (!interleaved && single === undefined) throw new ImageError('Scan JPEG sin componentes');
  const singleComponent =
    single === undefined ? undefined : frame.components[single.componentIndex];
  const mcuCols = interleaved ? frame.mcuCols : (singleComponent?.blocksWide ?? 0);
  const mcuRows = interleaved ? frame.mcuRows : (singleComponent?.blocksHigh ?? 0);
  const totalMcus = mcuCols * mcuRows;
  const blocksPerMcu = blockCountForScan(scan, frame, interleaved);
  checkBudget(totalMcus * blocksPerMcu);
  budget.blocks += totalMcus * blocksPerMcu;
  if (budget.blocks > MAX_JPEG_BLOCKS)
    throw new ImageError('Trabajo de decodificación JPEG excesivo');
  for (let mcuIndex = 0; mcuIndex < totalMcus; mcuIndex++) {
    if (interval > 0 && mcuIndex > 0 && mcuIndex % interval === 0) {
      consumeRestartMarker(state);
      onRestart();
    }
    const mcuX = mcuIndex % mcuCols;
    const mcuY = Math.floor(mcuIndex / mcuCols);
    if (!interleaved) {
      const componentIndex = single?.componentIndex ?? 0;
      onBlock(componentIndex, mcuX, mcuY);
      continue;
    }
    for (const scanComponent of scan.components) {
      const component = frame.components[scanComponent.componentIndex];
      if (component === undefined) throw new ImageError('Componente JPEG inexistente');
      for (let vertical = 0; vertical < component.v; vertical++) {
        for (let horizontal = 0; horizontal < component.h; horizontal++) {
          onBlock(
            scanComponent.componentIndex,
            mcuX * component.h + horizontal,
            mcuY * component.v + vertical,
          );
        }
      }
    }
  }
  alignEntropy(state);
}
