import type { ColorSpace } from './color-space.ts';
import type { CompiledFunction } from './pdf-function.ts';

const MAX_JUMP = 1 / 1024;
const CMYK_GAIN = 4;
const CURVED_GAIN = 16;

export function exponentialSteepness(
  c0: Float64Array,
  c1: Float64Array,
  exponent: number,
  domain: Float64Array,
): number | undefined {
  if (exponent !== 0 && exponent < 1) return undefined;
  const farthest = Math.max(Math.abs(domain[0] ?? 0), Math.abs(domain[1] ?? 1));
  let widest = 0;
  for (let index = 0; index < c0.length; index++) {
    widest = Math.max(widest, Math.abs((c1[index] ?? 0) - (c0[index] ?? 0)));
  }
  return exponent === 0 ? 0 : widest * exponent * farthest ** (exponent - 1);
}

export function arraySteepness(children: readonly CompiledFunction[]): number | undefined {
  let steepest = 0;
  for (const child of children) {
    const steepness = child.steepness?.();
    if (steepness === undefined) return undefined;
    steepest = Math.max(steepest, steepness);
  }
  return steepest;
}

export function stitchedSteepness(
  children: readonly CompiledFunction[],
  bounds: Float64Array,
  encode: Float64Array,
  domain: Float64Array,
): number | undefined {
  const outputCount = children[0]?.outputCount ?? 0;
  const input = new Float64Array(1);
  const before = new Float64Array(outputCount);
  const after = new Float64Array(outputCount);
  let steepest = 0;
  for (const [index, child] of children.entries()) {
    const steepness = child.steepness?.();
    const low = index === 0 ? (domain[0] ?? 0) : (bounds[index - 1] ?? 0);
    const high = index === bounds.length ? (domain[1] ?? 1) : (bounds[index] ?? 0);
    if (steepness === undefined || !(high > low)) return undefined;
    const from = encode[2 * index] ?? 0;
    const to = encode[2 * index + 1] ?? 1;
    steepest = Math.max(steepest, (steepness * Math.abs(to - from)) / (high - low));
    input[0] = from;
    child.evaluate(input, after, 0);
    if (index > 0 && farthestApart(before, after) > MAX_JUMP) return undefined;
    input[0] = to;
    child.evaluate(input, before, 0);
  }
  return steepest;
}

export function colorGain(space: ColorSpace): number | undefined {
  switch (space.kind) {
    case 'gray':
    case 'rgb':
      return 1;
    case 'cmyk':
      return CMYK_GAIN;
    case 'cal-gray':
      return space.gamma < 1 ? undefined : CURVED_GAIN * space.gamma;
    case 'cal-rgb': {
      const { gamma } = space;
      return Math.min(...gamma) < 1 ? undefined : CURVED_GAIN * Math.max(...gamma);
    }
    case 'lab':
    case 'profile':
      return CURVED_GAIN;
    case 'icc':
      return colorGain(space.alternate);
    case 'tint': {
      const steepness = space.transform.steepness?.();
      const gain = colorGain(space.alternate);
      return steepness === undefined || gain === undefined ? undefined : steepness * gain;
    }
    default:
      return undefined;
  }
}

function farthestApart(first: Float64Array, second: Float64Array): number {
  let distance = 0;
  for (let index = 0; index < first.length; index++) {
    distance = Math.max(distance, Math.abs((first[index] ?? 0) - (second[index] ?? 0)));
  }
  return distance;
}
