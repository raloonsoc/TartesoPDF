import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { TransferTable } from './draw-target.ts';
import { compileFunction } from './pdf-function.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { TRANSFER_CHANNELS, TRANSFER_LEVELS } from './transfer.ts';

const TRANSFER_FUNCTIONS = 4;
const SAMPLE_WORK = 64;
const MAX_LEVEL = TRANSFER_LEVELS - 1;

const sampledFunctions = new WeakMap<object, Float32Array>();
const stateTables = new WeakMap<object, TransferTable>();

export type TransferChange = { readonly table: TransferTable | undefined };

export function sampleTransferFunction(document: CosDocument, value: PdfObject): Float32Array {
  if (value === null || typeof value !== 'object') {
    throw new PdfError('La transferencia no es una función');
  }
  const cached = sampledFunctions.get(value);
  if (cached !== undefined) return cached;
  document.chargeWork(TRANSFER_LEVELS * SAMPLE_WORK);
  const transfer = compileFunction(document, value);
  if (transfer.inputCount !== 1 || transfer.outputCount !== 1) {
    throw new PdfError('La transferencia debe tener una entrada y un resultado');
  }
  const samples = new Float32Array(TRANSFER_LEVELS);
  const input = new Float64Array(1);
  const output = new Float64Array(1);
  for (let level = 0; level < TRANSFER_LEVELS; level++) {
    input[0] = level / MAX_LEVEL;
    transfer.evaluate(input, output, 0);
    samples[level] = Math.min(1, Math.max(0, output[0] ?? 0));
  }
  sampledFunctions.set(value, samples);
  return samples;
}

export function readStateTransfer(
  document: CosDocument,
  extGState: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
): TransferChange | undefined {
  for (const key of ['TR2', 'TR']) {
    const entry = extGState.entries.get(key);
    if (entry === undefined) continue;
    try {
      const value = document.resolve(entry);
      if (value === null) continue;
      return { table: readTable(document, value) };
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      addProblem(
        recorder,
        `No se admite la función de transferencia /${key} del estado gráfico /${name}: ${error.message}`,
      );
      return undefined;
    }
  }
  return undefined;
}

function readTable(document: CosDocument, value: PdfObject): TransferTable | undefined {
  if (value === null || typeof value !== 'object') {
    throw new PdfError('La transferencia no es una función');
  }
  if (value.kind === 'name') {
    if (value.value === 'Identity' || value.value === 'Default') return undefined;
    throw new PdfError(`Nombre de transferencia desconocido: /${value.value}`);
  }
  const cached = stateTables.get(value);
  if (cached !== undefined) return cached;
  const functions = value.kind === 'array' ? value.items : [value];
  if (value.kind === 'array' && functions.length !== TRANSFER_FUNCTIONS) {
    throw new PdfError(`Se esperaban ${TRANSFER_FUNCTIONS} funciones de transferencia`);
  }
  const table = new Uint8Array(TRANSFER_CHANNELS * TRANSFER_LEVELS);
  for (let channel = 0; channel < TRANSFER_CHANNELS; channel++) {
    const item = functions[channel] ?? functions[0] ?? null;
    writeChannel(document, document.resolve(item), table, channel * TRANSFER_LEVELS);
  }
  stateTables.set(value, table);
  return table;
}

function writeChannel(
  document: CosDocument,
  value: PdfObject,
  table: TransferTable,
  offset: number,
): void {
  if (isIdentity(value)) {
    for (let level = 0; level < TRANSFER_LEVELS; level++) table[offset + level] = level;
    return;
  }
  const samples = sampleTransferFunction(document, value);
  for (let level = 0; level < TRANSFER_LEVELS; level++) {
    table[offset + level] = Math.round((samples[level] ?? 0) * MAX_LEVEL);
  }
}

function isIdentity(value: PdfObject): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    value.kind === 'name' &&
    value.value === 'Identity'
  );
}
