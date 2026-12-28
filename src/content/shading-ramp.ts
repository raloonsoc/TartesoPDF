import { CHANNEL_MAX, toChannel, writeRgb } from './color-space.ts';
import type { ParametricShading } from './shading.ts';
import { outsideShadingBBox } from './shading-sample.ts';

const LAST_STEP = 1 << 14;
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

let positions = new Int32Array(0);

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
  if (positions.length < count) positions = new Int32Array(count);
  if (shading.kind === 'axial') locateAxialRow(shading, line, positions, count);
  else locateRadialRow(shading, line, positions, count);
  if (shading.bbox !== undefined) clearOutsideBBox(shading, line, positions, count);
  shading.ramp ??= new Int32Array(LAST_STEP + 1);
  const { ramp } = shading;
  fillMissingColors(shading, ramp, positions, count);
  const background = allowBackground ? backgroundWord(shading) : 0;
  for (let index = 0; index < count; index++) {
    const position = positions[index] ?? EMPTY;
    if (position >= 0) words[index] = ramp[position] ?? 0;
    else words[index] = position === BACKGROUND ? background : 0;
  }
}

function locateAxialRow(
  shading: ParametricShading,
  line: ShadingLine,
  output: Int32Array,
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
  const after = shading.extend[1] ? LAST_STEP : BACKGROUND;
  const start = (dx * (line.x - x0) + dy * (line.y - y0)) / lengthSquared;
  const step = (dx * line.stepX + dy * line.stepY) / lengthSquared;
  for (let index = 0; index < count; index++) {
    output[index] = stepAt(start + index * step, before, after);
  }
}

function locateRadialRow(
  shading: ParametricShading,
  line: ShadingLine,
  output: Int32Array,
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
  const after = shading.extend[1] ? LAST_STEP : BACKGROUND;
  const startX = line.x - x0;
  const startY = line.y - y0;
  if (centers === 0) {
    for (let index = 0; index < count; index++) {
      const qx = startX + index * line.stepX;
      const qy = startY + index * line.stepY;
      output[index] = stepAt((Math.sqrt(qx * qx + qy * qy) - r0) / dr, before, after);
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
    output[index] = r0 + circle * dr < 0 ? BACKGROUND : stepAt(circle, before, after);
  }
}

function stepAt(ratio: number, before: number, after: number): number {
  if (ratio < 0) return before;
  if (ratio > 1) return after;
  return (ratio * LAST_STEP + 0.5) | 0;
}

function clearOutsideBBox(
  { bbox }: ParametricShading,
  line: ShadingLine,
  output: Int32Array,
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

function fillMissingColors(
  shading: ParametricShading,
  ramp: Int32Array,
  steps: Int32Array,
  count: number,
): void {
  let missing = 0;
  let previous = EMPTY;
  for (let index = 0; index < count; index++) {
    const step = steps[index] ?? EMPTY;
    if (step === previous) continue;
    previous = step;
    if (step >= 0 && ramp[step] === 0) missing++;
  }
  if (missing === 0) return;
  const { function: fn, rgb, outputs } = shading;
  const pending = new Int32Array(missing);
  const inputs = new Float64Array(missing);
  const [low = 0, high = 1] = shading.domain;
  let next = 0;
  previous = EMPTY;
  for (let index = 0; index < count; index++) {
    const step = steps[index] ?? EMPTY;
    if (step === previous) continue;
    previous = step;
    if (step < 0 || ramp[step] !== 0) continue;
    pending[next] = step;
    inputs[next] = low + ((high - low) * step) / LAST_STEP;
    next++;
  }
  const size = outputs.length;
  const batch = fn.evaluateBatch === undefined ? undefined : new Float64Array(missing * size);
  if (batch !== undefined) fn.evaluateBatch?.(inputs, batch, missing);
  for (let index = 0; index < missing; index++) {
    if (batch === undefined) {
      shading.inputs[0] = inputs[index] ?? 0;
      fn.evaluate(shading.inputs, outputs, 0);
    } else {
      outputs.set(batch.subarray(index * size, (index + 1) * size));
    }
    writeRgb(shading.colorSpace, outputs, rgb);
    ramp[pending[index] ?? 0] = packColor(
      toChannel(rgb[0] ?? 0),
      toChannel(rgb[1] ?? 0),
      toChannel(rgb[2] ?? 0),
    );
  }
}
