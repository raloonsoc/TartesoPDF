import { CHANNEL_MAX, toChannel, writeRgb } from './color-space.ts';
import { colorGain } from './function-steepness.ts';
import type { ParametricShading, ShadingRamp } from './shading.ts';
import { outsideShadingBBox } from './shading-sample.ts';

const MIN_TABLE_STEPS = 1 << 14;
const MAX_TABLE_STEPS = 1 << 18;
const BACKGROUND = -1;
const EMPTY = -2;
const OPAQUE = CHANNEL_MAX << 24;
const PARALLEL_TOLERANCE = 1e-12;

export type ShadingLine = {
  readonly x: number;
  readonly y: number;
  readonly stepX: number;
  readonly stepY: number;
};

const EXACT: ShadingRamp = { kind: 'exact' };

let positions = new Float64Array(0);

function createRamp(shading: ParametricShading): ShadingRamp {
  const [low = 0, high = 1] = shading.domain;
  const steepness = shading.function.steepness?.();
  const gain = colorGain(shading.colorSpace);
  if (steepness === undefined || gain === undefined) return EXACT;
  const steepest = steepness * gain * Math.abs(high - low);
  const needed = steepest * CHANNEL_MAX;
  if (!(needed <= MAX_TABLE_STEPS)) return EXACT;
  const steps = needed <= MIN_TABLE_STEPS ? MIN_TABLE_STEPS : 2 ** Math.ceil(Math.log2(needed));
  return { kind: 'table', colors: new Int32Array(steps + 1) };
}

export function readShadingRow(
  shading: ParametricShading,
  line: ShadingLine,
  allowBackground: boolean,
  words: Int32Array,
): void {
  const count = words.length;
  if (shading.colorSpace.kind === 'none') {
    words.fill(0);
    return;
  }
  if (positions.length < count) positions = new Float64Array(count);
  if (shading.kind === 'axial') locateAxialRow(shading, line, positions, count);
  else locateRadialRow(shading, line, positions, count);
  if (shading.bbox !== undefined) clearOutsideBBox(shading, line, positions, count);
  if (shading.ramp.kind === 'unmeasured') shading.ramp = createRamp(shading);
  const { ramp } = shading;
  if (ramp.kind === 'table') writeRampColors(shading, ramp.colors, positions, words);
  else writeExactColors(shading, positions, words);
  const background = allowBackground ? backgroundWord(shading) : 0;
  for (let index = 0; index < count; index++) {
    const position = positions[index] ?? EMPTY;
    if (position < 0) words[index] = position === BACKGROUND ? background : 0;
  }
}

function locateAxialRow(
  shading: ParametricShading,
  line: ShadingLine,
  output: Float64Array,
  count: number,
): void {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = shading.coords;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lengthSquared = dx * dx + dy * dy;
  if (!(lengthSquared > 0)) {
    output.fill(BACKGROUND, 0, count);
    return;
  }
  const before = shading.extend[0] ? 0 : BACKGROUND;
  const after = shading.extend[1] ? 1 : BACKGROUND;
  const start = (dx * (line.x - x0) + dy * (line.y - y0)) / lengthSquared;
  const step = (dx * line.stepX + dy * line.stepY) / lengthSquared;
  for (let index = 0; index < count; index++) {
    output[index] = ratioAt(start + index * step, before, after);
  }
}

function locateRadialRow(
  shading: ParametricShading,
  line: ShadingLine,
  output: Float64Array,
  count: number,
): void {
  const [x0 = 0, y0 = 0, r0 = 0, x1 = 0, y1 = 0, r1 = 0] = shading.coords;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dr = r1 - r0;
  const centers = dx * dx + dy * dy;
  if ((r0 === 0 && r1 === 0) || (centers === 0 && dr === 0)) {
    output.fill(EMPTY, 0, count);
    return;
  }
  const before = shading.extend[0] ? 0 : BACKGROUND;
  const after = shading.extend[1] ? 1 : BACKGROUND;
  const startX = line.x - x0;
  const startY = line.y - y0;
  if (centers === 0) {
    for (let index = 0; index < count; index++) {
      const qx = startX + index * line.stepX;
      const qy = startY + index * line.stepY;
      output[index] = ratioAt((Math.sqrt(qx * qx + qy * qy) - r0) / dr, before, after);
    }
    return;
  }
  const a = centers - dr * dr;
  const tolerance = PARALLEL_TOLERANCE * Math.max(centers, dr * dr, 1);
  const parallel = Math.abs(a) <= tolerance;
  const lowest = shading.extend[0] ? Number.NEGATIVE_INFINITY : 0;
  const highest = shading.extend[1] ? Number.POSITIVE_INFINITY : 1;
  for (let index = 0; index < count; index++) {
    const qx = startX + index * line.stepX;
    const qy = startY + index * line.stepY;
    const b = -2 * (qx * dx + qy * dy + r0 * dr);
    const c = qx * qx + qy * qy - r0 * r0;
    let circle: number;
    if (parallel) {
      if (Math.abs(b) <= tolerance) {
        output[index] = EMPTY;
        continue;
      }
      circle = -c / b;
    } else {
      const discriminant = b * b - 4 * a * c;
      if (discriminant < 0) {
        output[index] = BACKGROUND;
        continue;
      }
      const root = Math.sqrt(discriminant);
      const first = (-b - root) / (2 * a);
      const second = (-b + root) / (2 * a);
      const largest = Math.max(first, second);
      const paints = r0 + largest * dr >= 0 && largest >= lowest && largest <= highest;
      circle = paints ? largest : Math.min(first, second);
    }
    output[index] = r0 + circle * dr < 0 ? BACKGROUND : ratioAt(circle, before, after);
  }
}

function ratioAt(ratio: number, before: number, after: number): number {
  if (ratio < 0) return before;
  if (ratio > 1) return after;
  return ratio;
}

function clearOutsideBBox(
  { bbox }: ParametricShading,
  line: ShadingLine,
  output: Float64Array,
  count: number,
): void {
  for (let index = 0; index < count; index++) {
    const x = line.x + index * line.stepX;
    const y = line.y + index * line.stepY;
    if (outsideShadingBBox(bbox, x, y)) output[index] = EMPTY;
  }
}

function backgroundWord({ background }: ParametricShading): number {
  if (background === undefined) return 0;
  return packColor(background.red, background.green, background.blue);
}

function packColor(red: number, green: number, blue: number): number {
  return OPAQUE | (blue << 16) | (green << 8) | red;
}

function writeExactColors(
  shading: ParametricShading,
  ratios: Float64Array,
  words: Int32Array,
): void {
  const count = words.length;
  const inputs = new Float64Array(count);
  let pending = 0;
  let previous = EMPTY;
  for (let index = 0; index < count; index++) {
    const ratio = ratios[index] ?? EMPTY;
    if (ratio >= 0 && ratio !== previous) inputs[pending++] = ratio;
    previous = ratio;
  }
  if (pending === 0) return;
  const colors = new Int32Array(pending);
  evaluateColors(shading, inputs, colors);
  let color = -1;
  previous = EMPTY;
  for (let index = 0; index < count; index++) {
    const ratio = ratios[index] ?? EMPTY;
    if (ratio >= 0) {
      if (ratio !== previous) color += 1;
      words[index] = colors[color] ?? 0;
    }
    previous = ratio;
  }
}

function writeRampColors(
  shading: ParametricShading,
  ramp: Int32Array,
  ratios: Float64Array,
  words: Int32Array,
): void {
  const count = words.length;
  const last = ramp.length - 1;
  let missing = 0;
  let previous = EMPTY;
  for (let index = 0; index < count; index++) {
    const step = stepOf(ratios[index] ?? EMPTY, last);
    if (step === previous) continue;
    previous = step;
    if (step >= 0 && ramp[step] === 0) missing++;
  }
  if (missing > 0) fillMissingColors(shading, ramp, ratios, count, missing);
  for (let index = 0; index < count; index++) {
    const step = stepOf(ratios[index] ?? EMPTY, last);
    if (step >= 0) words[index] = ramp[step] ?? 0;
  }
}

function stepOf(ratio: number, last: number): number {
  return ratio < 0 ? EMPTY : (ratio * last + 0.5) | 0;
}

function fillMissingColors(
  shading: ParametricShading,
  ramp: Int32Array,
  ratios: Float64Array,
  count: number,
  missing: number,
): void {
  const last = ramp.length - 1;
  const pending = new Int32Array(missing);
  const inputs = new Float64Array(missing);
  let next = 0;
  let previous = EMPTY;
  for (let index = 0; index < count; index++) {
    const step = stepOf(ratios[index] ?? EMPTY, last);
    if (step === previous) continue;
    previous = step;
    if (step < 0 || ramp[step] !== 0) continue;
    pending[next] = step;
    inputs[next] = step / last;
    next++;
  }
  const colors = new Int32Array(missing);
  evaluateColors(shading, inputs, colors);
  for (let index = 0; index < missing; index++) {
    ramp[pending[index] ?? 0] = colors[index] ?? 0;
  }
}

function evaluateColors(
  shading: ParametricShading,
  ratios: Float64Array,
  colors: Int32Array,
): void {
  const { function: fn, rgb, outputs } = shading;
  const [low = 0, high = 1] = shading.domain;
  const count = colors.length;
  const inputs = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    inputs[index] = low + (high - low) * (ratios[index] ?? 0);
  }
  const size = outputs.length;
  const batch = fn.evaluateBatch === undefined ? undefined : new Float64Array(count * size);
  if (batch !== undefined) fn.evaluateBatch?.(inputs, batch, count);
  for (let index = 0; index < count; index++) {
    if (batch === undefined) {
      shading.inputs[0] = inputs[index] ?? 0;
      fn.evaluate(shading.inputs, outputs, 0);
    } else {
      outputs.set(batch.subarray(index * size, (index + 1) * size));
    }
    writeRgb(shading.colorSpace, outputs, rgb);
    colors[index] = packColor(
      toChannel(rgb[0] ?? 0),
      toChannel(rgb[1] ?? 0),
      toChannel(rgb[2] ?? 0),
    );
  }
}
