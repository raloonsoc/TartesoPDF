import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { compileCalculatorFunction } from './calculator-function.ts';
import { arraySteepness, exponentialSteepness, stitchedSteepness } from './function-steepness.ts';
import {
  MAX_FUNCTION_OUTPUTS,
  type CompileBudget,
  clamp,
  clampRange,
  readFixedNumbers,
  readNumbersArray,
  readOptionalNumberArray,
  readRange,
  readRequiredDomain,
  requireNumber,
} from './function-values.ts';
import { compileSampledFunction } from './sampled-function.ts';

export type CompiledFunction = {
  readonly inputCount: number;
  readonly outputCount: number;
  readonly evaluate: (inputs: Float64Array, outputs: Float64Array, outputOffset: number) => void;
  readonly evaluateBatch?: (inputs: Float64Array, outputs: Float64Array, count: number) => void;
  readonly steepness?: () => number | undefined;
};

type CompiledNode = {
  readonly compiled: CompiledFunction;
  readonly height: number;
};

type CompileState = {
  nodes: number;
  deepest: number;
  readonly budget: CompileBudget;
  readonly active: Set<object>;
  readonly shared: Map<object, CompiledNode>;
};

const MAX_FUNCTION_DEPTH = 32;
const MAX_FUNCTION_NODES = 16_384;
const MAX_STITCH_FUNCTIONS = 8192;
const MAX_COMPILED_INSTRUCTIONS = 1 << 21;
const MAX_COMPILED_BYTES = 32 * 1024 * 1024;

export function compileFunction(document: CosDocument, object: PdfObject): CompiledFunction {
  const state: CompileState = {
    nodes: 0,
    deepest: 0,
    budget: { instructions: MAX_COMPILED_INSTRUCTIONS, bytes: MAX_COMPILED_BYTES },
    active: new Set(),
    shared: new Map(),
  };
  return compileFunctionAt(document, object, state, 0);
}

function compileFunctionAt(
  document: CosDocument,
  object: PdfObject,
  state: CompileState,
  depth: number,
): CompiledFunction {
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') {
    throw new PdfError('La función PDF no es válida');
  }
  const known = state.shared.get(value);
  const deepest = depth + (known?.height ?? 0);
  if (deepest >= MAX_FUNCTION_DEPTH) {
    throw new PdfError(`La anidación de funciones supera el límite de ${MAX_FUNCTION_DEPTH}`);
  }
  if (known !== undefined) {
    state.deepest = Math.max(state.deepest, deepest);
    return known.compiled;
  }
  if (state.active.has(value)) {
    throw new PdfError('Ciclo en la definición de una función PDF');
  }
  if (state.nodes >= MAX_FUNCTION_NODES) {
    throw new PdfError(`El número de funciones supera el límite de ${MAX_FUNCTION_NODES}`);
  }
  const outer = state.deepest;
  state.deepest = depth;
  state.active.add(value);
  state.nodes += 1;
  try {
    const compiled = compileValue(document, value, state, depth);
    state.shared.set(value, { compiled, height: state.deepest - depth });
    return compiled;
  } finally {
    state.active.delete(value);
    state.deepest = Math.max(outer, state.deepest);
  }
}

function compileValue(
  document: CosDocument,
  value: Extract<PdfObject, object>,
  state: CompileState,
  depth: number,
): CompiledFunction {
  if (value.kind === 'array') {
    return compileFunctionArray(document, value.items, state, depth);
  }
  if (value.kind !== 'dictionary' && value.kind !== 'stream') {
    throw new PdfError('La función PDF no es un diccionario');
  }
  const dictionary = value.kind === 'stream' ? value.dictionary : value;
  const type = requireNumber(document, dictionary, 'FunctionType', 'función');
  if (!Number.isInteger(type)) throw new PdfError('El tipo de función PDF no es entero');
  switch (type) {
    case 0:
      if (value.kind !== 'stream') {
        throw new PdfError('La función PDF de tipo 0 no es un stream');
      }
      return compileSampledFunction(document, value, state.budget);
    case 2:
      return compileExponentialFunction(document, dictionary);
    case 3:
      return compileStitchingFunction(document, dictionary, state, depth);
    case 4:
      if (value.kind !== 'stream') {
        throw new PdfError('La función PDF de tipo 4 no es un stream');
      }
      return compileCalculatorFunction(document, value, state.budget);
    default:
      throw new PdfError(`Función PDF de tipo ${type} no admitida`);
  }
}

function compileFunctionArray(
  document: CosDocument,
  items: readonly PdfObject[],
  state: CompileState,
  depth: number,
): CompiledFunction {
  if (items.length === 0 || items.length > MAX_FUNCTION_OUTPUTS) {
    throw new PdfError(`El array de funciones tiene un tamaño inválido: ${items.length}`);
  }
  const children = items.map((item) => compileFunctionAt(document, item, state, depth + 1));
  const first = children[0];
  if (first === undefined) throw new PdfError('El array de funciones está vacío');
  const inputCount = first.inputCount;
  const outputCount = children.length;
  for (const child of children) {
    if (child.inputCount !== inputCount || child.outputCount !== 1) {
      throw new PdfError('Las funciones del array no tienen una aridad compatible');
    }
  }
  return {
    inputCount,
    outputCount,
    evaluate(inputs, outputs, outputOffset) {
      for (let index = 0; index < children.length; index++) {
        const child = children[index];
        if (child !== undefined) child.evaluate(inputs, outputs, outputOffset + index);
      }
    },
    steepness: () => arraySteepness(children),
  };
}

function compileExponentialFunction(
  document: CosDocument,
  dictionary: PdfDictionary,
): CompiledFunction {
  const domain = readRequiredDomain(document, dictionary, 1, 'función exponencial');
  const c0Raw = readOptionalNumberArray(document, dictionary, 'C0', 'función exponencial');
  const c1Raw = readOptionalNumberArray(document, dictionary, 'C1', 'función exponencial');
  const componentCount = Math.max(c0Raw?.length ?? 0, c1Raw?.length ?? 0, 1);
  if (componentCount > MAX_FUNCTION_OUTPUTS) {
    throw new PdfError(`La función exponencial supera los ${MAX_FUNCTION_OUTPUTS} resultados`);
  }
  if (c0Raw !== undefined && c0Raw.length !== componentCount) {
    throw new PdfError('El tamaño de /C0 no coincide con el de /C1');
  }
  if (c1Raw !== undefined && c1Raw.length !== componentCount) {
    throw new PdfError('El tamaño de /C1 no coincide con el de /C0');
  }
  const c0 = new Float64Array(componentCount);
  const c1 = new Float64Array(componentCount);
  for (let index = 0; index < componentCount; index++) {
    c0[index] = c0Raw?.[index] ?? 0;
    c1[index] = c1Raw?.[index] ?? 1;
  }
  const exponent = requireNumber(document, dictionary, 'N', 'función exponencial');
  const reachesZero = (domain[0] ?? 0) <= 0 && (domain[1] ?? 1) >= 0;
  if (!Number.isFinite(exponent) || (exponent < 0 && reachesZero)) {
    throw new PdfError('El exponente /N de la función exponencial no es válido');
  }
  const range = readRange(document, dictionary, componentCount, 'función exponencial');
  const lowestBase = Number.isInteger(exponent) ? Number.NEGATIVE_INFINITY : 0;
  return {
    inputCount: 1,
    outputCount: componentCount,
    evaluate(inputs, outputs, outputOffset) {
      const x = clamp(inputs[0] ?? 0, domain[0] ?? 0, domain[1] ?? 1);
      const factor = Math.max(x, lowestBase) ** exponent;
      for (let index = 0; index < componentCount; index++) {
        const start = c0[index] ?? 0;
        const delta = (c1[index] ?? 0) - start;
        outputs[outputOffset + index] = delta === 0 ? start : start + delta * factor;
      }
      if (range !== undefined) clampRange(outputs, outputOffset, componentCount, range);
    },
    steepness: () => exponentialSteepness(c0, c1, exponent, domain),
  };
}

function compileStitchingFunction(
  document: CosDocument,
  dictionary: PdfDictionary,
  state: CompileState,
  depth: number,
): CompiledFunction {
  const domain = readRequiredDomain(document, dictionary, 1, 'función de empalme');
  const functionsEntry = dictionary.entries.get('Functions');
  if (functionsEntry === undefined) {
    throw new PdfError('La función de empalme no tiene /Functions');
  }
  const functionsValue = document.resolve(functionsEntry);
  if (
    functionsValue === null ||
    typeof functionsValue !== 'object' ||
    functionsValue.kind !== 'array'
  ) {
    throw new PdfError('/Functions de la función de empalme no es un array');
  }
  const items = functionsValue.items;
  if (items.length === 0 || items.length > MAX_STITCH_FUNCTIONS) {
    throw new PdfError(`El número de funciones de empalme no es válido: ${items.length}`);
  }
  const children = items.map((item) => compileFunctionAt(document, item, state, depth + 1));
  const first = children[0];
  if (first === undefined) throw new PdfError('La función de empalme está vacía');
  const outputCount = first.outputCount;
  if (outputCount < 1 || outputCount > MAX_FUNCTION_OUTPUTS) {
    throw new PdfError(`La función de empalme tiene ${outputCount} resultados no válidos`);
  }
  for (const child of children) {
    if (child.inputCount !== 1 || child.outputCount !== outputCount) {
      throw new PdfError('Las funciones de empalme no tienen una aridad compatible');
    }
  }
  const bounds = readBounds(document, dictionary, children.length, domain);
  const encode = readEncode(document, dictionary, children.length);
  const range = readRange(document, dictionary, outputCount, 'función de empalme');
  const input = new Float64Array(1);
  return {
    inputCount: 1,
    outputCount,
    evaluate(inputs, outputs, outputOffset) {
      const low = domain[0] ?? 0;
      const high = domain[1] ?? 1;
      const x = clamp(inputs[0] ?? 0, low, high);
      const segment = findSegment(bounds, x);
      const segmentLow = segment === 0 ? low : (bounds[segment - 1] ?? low);
      const segmentHigh = segment === bounds.length ? high : (bounds[segment] ?? high);
      const e0 = encode[2 * segment] ?? 0;
      const e1 = encode[2 * segment + 1] ?? 1;
      const ratio = segmentHigh > segmentLow ? (x - segmentLow) / (segmentHigh - segmentLow) : 0;
      input[0] = e0 + ratio * (e1 - e0);
      const child = children[segment];
      if (child !== undefined) child.evaluate(input, outputs, outputOffset);
      if (range !== undefined) clampRange(outputs, outputOffset, outputCount, range);
    },
    steepness: () => stitchedSteepness(children, bounds, encode, domain),
  };
}

function findSegment(bounds: Float64Array, x: number): number {
  let low = 0;
  let high = bounds.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (x >= (bounds[middle] ?? 0)) low = middle + 1;
    else high = middle;
  }
  return low;
}

function readBounds(
  document: CosDocument,
  dictionary: PdfDictionary,
  functionCount: number,
  domain: Float64Array,
): Float64Array {
  const entry = dictionary.entries.get('Bounds');
  if (entry === undefined) {
    throw new PdfError('La función de empalme no tiene /Bounds');
  }
  const numbers = readNumbersArray(document, entry, '/Bounds de la función de empalme');
  if (numbers.length !== functionCount - 1) {
    throw new PdfError('/Bounds no coincide con el número de funciones de empalme');
  }
  const low = domain[0] ?? 0;
  const high = domain[1] ?? 1;
  const bounds = new Float64Array(numbers.length);
  let previous = low;
  for (let index = 0; index < numbers.length; index++) {
    const value = numbers[index] ?? 0;
    if (!(value > previous) || value < low || value > high) {
      throw new PdfError('/Bounds de la función de empalme no es creciente o sale de /Domain');
    }
    bounds[index] = value;
    previous = value;
  }
  return bounds;
}

function readEncode(
  document: CosDocument,
  dictionary: PdfDictionary,
  functionCount: number,
): Float64Array {
  const entry = dictionary.entries.get('Encode');
  if (entry === undefined) {
    throw new PdfError('La función de empalme no tiene /Encode');
  }
  const numbers = readFixedNumbers(
    document,
    entry,
    functionCount * 2,
    '/Encode de la función de empalme',
  );
  return Float64Array.from(numbers);
}
