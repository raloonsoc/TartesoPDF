import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import {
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
import type { CompiledFunction } from './pdf-function.ts';

const MAX_SAMPLED_INPUTS = 8;
const MAX_SAMPLED_FUNCTION_SAMPLES = 1 << 20;
const MAX_SAMPLED_FUNCTION_BYTES = 16 * 1024 * 1024;
const VALID_SAMPLE_BITS = new Set([1, 2, 4, 8, 12, 16, 24, 32]);

export function compileSampledFunction(
  document: CosDocument,
  stream: PdfStream,
  budget: CompileBudget,
): CompiledFunction {
  const dictionary = stream.dictionary;
  const sizes = readSize(document, dictionary);
  const inputCount = sizes.length;
  if (inputCount > MAX_SAMPLED_INPUTS) {
    throw new PdfError(`La función muestreada supera los ${MAX_SAMPLED_INPUTS} entradas`);
  }
  const bits = requireNumber(document, dictionary, 'BitsPerSample', 'función muestreada');
  if (!VALID_SAMPLE_BITS.has(bits)) {
    throw new PdfError(`BitsPerSample inválido en la función muestreada: ${bits}`);
  }
  const order = readOptionalNumber(document, dictionary, 'Order', 'función muestreada') ?? 1;
  if (order !== 1) {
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
  let bytes: Uint8Array;
  try {
    bytes = document.readStream(stream, MAX_SAMPLED_FUNCTION_BYTES);
  } catch (error) {
    if (error instanceof PdfError) throw error;
    throw new PdfError('No se pudo leer el stream de la función muestreada');
  }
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
  const lows = new Int32Array(inputCount);
  const highs = new Int32Array(inputCount);
  const fractions = new Float64Array(inputCount);
  const maxRaw = 2 ** bits - 1;
  return {
    inputCount,
    outputCount,
    evaluate(inputs, outputs, outputOffset) {
      for (let dimension = 0; dimension < inputCount; dimension++) {
        const size = sizes[dimension] ?? 1;
        const lowDomain = domain[2 * dimension] ?? 0;
        const highDomain = domain[2 * dimension + 1] ?? 1;
        const e0 = encode[2 * dimension] ?? 0;
        const e1 = encode[2 * dimension + 1] ?? size - 1;
        const x = clamp(inputs[dimension] ?? 0, lowDomain, highDomain);
        const ratio = highDomain > lowDomain ? (x - lowDomain) / (highDomain - lowDomain) : 0;
        const coordinate = clamp(e0 + ratio * (e1 - e0), 0, size - 1);
        const low = Math.floor(coordinate);
        const high = low < size - 1 ? low + 1 : low;
        lows[dimension] = low;
        highs[dimension] = high;
        fractions[dimension] = high === low ? 0 : coordinate - low;
      }
      for (let channel = 0; channel < outputCount; channel++) outputs[outputOffset + channel] = 0;
      const cornerCount = 1 << inputCount;
      for (let corner = 0; corner < cornerCount; corner++) {
        let weight = 1;
        let sampleIndex = 0;
        for (let dimension = 0; dimension < inputCount; dimension++) {
          const upper = ((corner >> dimension) & 1) !== 0;
          const index = upper ? (highs[dimension] ?? 0) : (lows[dimension] ?? 0);
          const fraction = fractions[dimension] ?? 0;
          weight *= upper ? fraction : 1 - fraction;
          sampleIndex += index * (strides[dimension] ?? 1);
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
  };
}

function readSize(document: CosDocument, dictionary: PdfDictionary): number[] {
  const entry = dictionary.entries.get('Size');
  if (entry === undefined) throw new PdfError('La función muestreada no tiene /Size');
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    throw new PdfError('/Size de la función muestreada no es un array');
  }
  if (value.items.length === 0) throw new PdfError('/Size de la función muestreada está vacío');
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
