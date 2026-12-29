import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import {
  MAX_FUNCTION_INPUTS,
  MAX_FUNCTION_OUTPUTS,
  chargeBudget,
  type CompileBudget,
  clamp,
  clampRange,
  readBits,
  readFixedNumbers,
  readOptionalNumber,
  readRequiredDomain,
  readRequiredRange,
  requireNumber,
} from './function-values.ts';
import { pageScope, reportPageProblem } from './page-scope.ts';
import type { CompiledFunction } from './pdf-function.ts';
import {
  CUBIC_TAPS,
  createSampleTaps,
  LINEAR_TAPS,
  type SampleTaps,
  setCubicTaps,
  setLinearTaps,
} from './sample-taps.ts';

const MAX_COMBINATION_BITS = 24;
const MAX_SAMPLED_FUNCTION_SAMPLES = 1 << MAX_COMBINATION_BITS;
const MAX_SAMPLED_FUNCTION_BYTES = 32 * 1024 * 1024;
const MAX_SAMPLES_PER_EVALUATION = 1 << 8;
const COMBINATIONS_PER_CHARGE = 1 << 12;
const CHARGE_MASK = COMBINATIONS_PER_CHARGE - 1;
const MAX_MEASURED_SAMPLES = 1 << 14;
const SINGLE_TAP = 1;
const LINEAR_ORDER = 1;
const CUBIC_ORDER = 3;
const VALID_SAMPLE_BITS = new Set([1, 2, 4, 8, 12, 16, 24, 32]);

const reportedPages = new WeakSet<object>();

export function compileSampledFunction(
  document: CosDocument,
  stream: PdfStream,
  budget: CompileBudget,
): CompiledFunction {
  const dictionary = stream.dictionary;
  const sizes = readSize(document, dictionary);
  const inputCount = sizes.length;
  const bits = requireNumber(document, dictionary, 'BitsPerSample', 'función muestreada');
  if (!VALID_SAMPLE_BITS.has(bits)) {
    throw new PdfError(`BitsPerSample inválido en la función muestreada: ${bits}`);
  }
  const order =
    readOptionalNumber(document, dictionary, 'Order', 'función muestreada') ?? LINEAR_ORDER;
  if (order !== LINEAR_ORDER && order !== CUBIC_ORDER) {
    throw new PdfError(`Orden ${order} no admitido en una función muestreada`);
  }
  const domain = readRequiredDomain(document, dictionary, inputCount, 'función muestreada');
  const range = readRequiredRange(document, dictionary, 'función muestreada');
  const outputCount = range.length / 2;
  if (outputCount < 1 || outputCount > MAX_FUNCTION_OUTPUTS) {
    throw new PdfError(`La función muestreada tiene ${outputCount} resultados no válidos`);
  }
  let sampleCount = 1;
  for (const size of sizes) {
    sampleCount *= size;
    if (!Number.isSafeInteger(sampleCount)) {
      throw new PdfError('El tamaño de la función muestreada no es válido');
    }
  }
  if (sampleCount > MAX_SAMPLED_FUNCTION_SAMPLES) {
    throw new PdfError(
      `La función muestreada supera el límite de ${MAX_SAMPLED_FUNCTION_SAMPLES} muestras`,
    );
  }
  const totalSamples = sampleCount * outputCount;
  if (!Number.isSafeInteger(totalSamples)) {
    throw new PdfError('El tamaño de la función muestreada no es válido');
  }
  const encode = readEncodeOptional(document, dictionary, sizes);
  const decode = readDecode(document, dictionary, outputCount, range);
  const bytes = document.readStream(stream, MAX_SAMPLED_FUNCTION_BYTES);
  chargeBudget(budget, 'bytes', bytes.length);
  const requiredBytes = Math.ceil((totalSamples * bits) / 8);
  if (bytes.length < requiredBytes) {
    throw new PdfError(
      `La función muestreada está truncada: se esperaban ${requiredBytes} bytes y hay ${bytes.length}`,
    );
  }
  const strides = new Int32Array(inputCount);
  let stride = 1;
  for (let index = 0; index < inputCount; index++) {
    strides[index] = stride;
    stride *= sizes[index] ?? 1;
  }
  const tapCounts = readTapCounts(document, order, sizes);
  const tapBits = readTapBits(tapCounts);
  const activeDimensions = new Int32Array(inputCount);
  const activeShifts = new Int32Array(inputCount);
  const taps = createSampleTaps(inputCount);
  const maxRaw = 2 ** bits - 1;
  let unchargedCombinations = 0;
  return {
    inputCount,
    outputCount,
    evaluate(inputs, outputs, outputOffset) {
      let fixedIndex = 0;
      let activeCount = 0;
      let combinationBits = 0;
      for (let dimension = 0; dimension < inputCount; dimension++) {
        const size = sizes[dimension] ?? 1;
        const lowDomain = domain[2 * dimension] ?? 0;
        const highDomain = domain[2 * dimension + 1] ?? 1;
        const e0 = encode[2 * dimension] ?? 0;
        const e1 = encode[2 * dimension + 1] ?? size - 1;
        const x = clamp(inputs[dimension] ?? 0, lowDomain, highDomain);
        const ratio = highDomain > lowDomain ? (x - lowDomain) / (highDomain - lowDomain) : 0;
        const coordinate = clamp(e0 + ratio * (e1 - e0), 0, size - 1);
        const tapCount = tapCounts[dimension] ?? LINEAR_TAPS;
        if (tapCount === CUBIC_TAPS) setCubicTaps(taps, dimension, coordinate, size);
        else setLinearTaps(taps, dimension, coordinate, size);
        const whole = wholeWeightTap(taps, dimension, tapCount);
        if (whole >= 0) {
          fixedIndex += (taps.indices[whole] ?? 0) * (strides[dimension] ?? 1);
          continue;
        }
        activeDimensions[activeCount] = dimension;
        activeShifts[activeCount] = combinationBits;
        activeCount += 1;
        combinationBits += tapBits[dimension] ?? 0;
      }
      for (let channel = 0; channel < outputCount; channel++) outputs[outputOffset + channel] = 0;
      const combinationCount = 1 << combinationBits;
      unchargedCombinations += Math.min(combinationCount, COMBINATIONS_PER_CHARGE);
      if (unchargedCombinations >= COMBINATIONS_PER_CHARGE) {
        document.chargeWork(unchargedCombinations * outputCount);
        unchargedCombinations = 0;
      }
      for (let combination = 0; combination < combinationCount; combination++) {
        if (combination > 0 && (combination & CHARGE_MASK) === 0) {
          document.chargeWork(COMBINATIONS_PER_CHARGE * outputCount);
        }
        let weight = 1;
        let sampleIndex = fixedIndex;
        for (let active = 0; active < activeCount; active++) {
          const dimension = activeDimensions[active] ?? 0;
          const mask = (tapCounts[dimension] ?? LINEAR_TAPS) - 1;
          const tap =
            dimension * CUBIC_TAPS + ((combination >> (activeShifts[active] ?? 0)) & mask);
          weight *= taps.weights[tap] ?? 0;
          sampleIndex += (taps.indices[tap] ?? 0) * (strides[dimension] ?? 1);
        }
        if (weight === 0) continue;
        for (let channel = 0; channel < outputCount; channel++) {
          const element = sampleIndex * outputCount + channel;
          const raw = readBits(bytes, element * bits, bits);
          const d0 = decode[2 * channel] ?? 0;
          const d1 = decode[2 * channel + 1] ?? 1;
          const value = d0 + (raw / maxRaw) * (d1 - d0);
          outputs[outputOffset + channel] = (outputs[outputOffset + channel] ?? 0) + value * weight;
        }
      }
      clampRange(outputs, outputOffset, outputCount, range);
    },
    steepness() {
      const [size = 1] = sizes;
      if (inputCount !== 1 || order !== LINEAR_ORDER || size > MAX_MEASURED_SAMPLES) {
        return undefined;
      }
      const width = (domain[1] ?? 1) - (domain[0] ?? 0);
      if (!(width > 0)) return 0;
      const reach = Math.abs((encode[1] ?? 0) - (encode[0] ?? 0)) / width;
      let steepest = 0;
      for (let channel = 0; channel < outputCount; channel++) {
        const span = Math.abs((decode[2 * channel + 1] ?? 1) - (decode[2 * channel] ?? 0));
        let previous = readBits(bytes, channel * bits, bits);
        for (let sample = 1; sample < size; sample++) {
          const raw = readBits(bytes, (sample * outputCount + channel) * bits, bits);
          steepest = Math.max(steepest, (Math.abs(raw - previous) / maxRaw) * span);
          previous = raw;
        }
      }
      return steepest * reach;
    },
  };
}

function readTapBits(tapCounts: readonly number[]): Int32Array {
  const tapBits = Int32Array.from(tapCounts, (count) => Math.log2(count));
  const total = tapBits.reduce((sum, count) => sum + count, 0);
  if (total > MAX_COMBINATION_BITS) {
    throw new PdfError(
      `La función muestreada supera las ${1 << MAX_COMBINATION_BITS} combinaciones por evaluación`,
    );
  }
  return tapBits;
}

function wholeWeightTap(taps: SampleTaps, dimension: number, tapCount: number): number {
  const base = dimension * CUBIC_TAPS;
  let whole = -1;
  for (let tap = base; tap < base + tapCount; tap++) {
    const weight = taps.weights[tap] ?? 0;
    if (weight === 0) continue;
    if (weight !== 1 || whole >= 0) return -1;
    whole = tap;
  }
  return whole;
}

function readTapCounts(
  document: CosDocument,
  order: number,
  sizes: readonly number[],
): readonly number[] {
  const linear = sizes.map((size): number => (size === 1 ? SINGLE_TAP : LINEAR_TAPS));
  if (order !== CUBIC_ORDER) return linear;
  const cubic = sizes.map((size, index) =>
    size < CUBIC_TAPS ? (linear[index] ?? LINEAR_TAPS) : CUBIC_TAPS,
  );
  const samples = cubic.reduce((total, taps) => total * taps, 1);
  if (samples <= MAX_SAMPLES_PER_EVALUATION) return cubic;
  reportLinearFallback(document);
  return linear;
}

function reportLinearFallback(document: CosDocument): void {
  const page = pageScope(document);
  if (reportedPages.has(page)) return;
  reportedPages.add(page);
  reportPageProblem(
    document,
    `La función muestreada de orden 3 supera el tope de ${MAX_SAMPLES_PER_EVALUATION} muestras por evaluación: se interpola linealmente`,
  );
}

function readSize(document: CosDocument, dictionary: PdfDictionary): number[] {
  const entry = dictionary.entries.get('Size');
  if (entry === undefined) throw new PdfError('La función muestreada no tiene /Size');
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError('/Size de la función muestreada no es un array');
  }
  if (value.items.length === 0) throw new PdfError('/Size de la función muestreada está vacío');
  if (value.items.length > MAX_FUNCTION_INPUTS) {
    throw new PdfError(`La función muestreada supera las ${MAX_FUNCTION_INPUTS} entradas`);
  }
  const sizes: number[] = [];
  for (const item of value.items) {
    const size = document.resolve(item);
    if (typeof size !== 'number' || !Number.isInteger(size) || size < 1) {
      throw new PdfError('Valor inválido en /Size de la función muestreada');
    }
    sizes.push(size);
  }
  return sizes;
}

function readEncodeOptional(
  document: CosDocument,
  dictionary: PdfDictionary,
  sizes: readonly number[],
): Float64Array {
  const entry = dictionary.entries.get('Encode');
  if (entry === undefined) {
    const encode = new Float64Array(sizes.length * 2);
    for (let index = 0; index < sizes.length; index++) {
      encode[2 * index] = 0;
      encode[2 * index + 1] = (sizes[index] ?? 1) - 1;
    }
    return encode;
  }
  const numbers = readFixedNumbers(
    document,
    entry,
    sizes.length * 2,
    '/Encode de la función muestreada',
  );
  return Float64Array.from(numbers);
}

function readDecode(
  document: CosDocument,
  dictionary: PdfDictionary,
  outputCount: number,
  range: Float64Array,
): Float64Array {
  const entry = dictionary.entries.get('Decode');
  if (entry === undefined) return range;
  const numbers = readFixedNumbers(
    document,
    entry,
    outputCount * 2,
    '/Decode de la función muestreada',
  );
  return Float64Array.from(numbers);
}
