import type { Clip } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import type { WorkCharge } from './coverage.ts';
import { type Matrix, type Path, PathVerb } from './path.ts';
import type { StrokeStyle } from './stroke.ts';
import type { Color, Surface } from './surface.ts';
import { cover } from './tiny.ts';

export const THIN_PATH_VERBS = 100_000;

const MAX_WIDTH_PX = 1 / 16;
const MAX_ACCUMULATOR_PIXELS = 1 << 24;
const PIXELS_PER_CHARGE = 1 << 16;
const PIXEL_WORK = 8;

type Canvas = {
  readonly ink: Float32Array;
  readonly width: number;
  readonly height: number;
  top: number;
  bottom: number;
  pending: number;
  readonly charge: WorkCharge | undefined;
};

let accumulator = new Float32Array(0);

export function strokeThin(
  surface: Surface,
  path: Path,
  style: StrokeStyle,
  matrix: Matrix,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
  charge?: WorkCharge,
): boolean {
  const { verbs, points } = path;
  if (verbs.length <= THIN_PATH_VERBS || style.dash.lengths.length > 0) return false;
  const { a, b, c, d, e, f } = matrix;
  const widthPx = style.width * Math.sqrt(Math.abs(a * d - b * c));
  const stretch = Math.max(Math.hypot(a, b), Math.hypot(c, d)) * style.width;
  if (!(widthPx > 0 && stretch <= MAX_WIDTH_PX)) return false;
  const size = surface.width * surface.height;
  if (size > MAX_ACCUMULATOR_PIXELS) return false;
  for (const verb of verbs) {
    if (verb === PathVerb.quadratic || verb === PathVerb.cubic) return false;
  }
  if (accumulator.length < size) accumulator = new Float32Array(size);
  const canvas: Canvas = {
    ink: accumulator,
    width: surface.width,
    height: surface.height,
    top: surface.height,
    bottom: 0,
    pending: 0,
    charge,
  };
  const dot = style.cap === 'round' ? (Math.PI * widthPx * widthPx) / 4 : 0;
  let index = 0;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  try {
    for (const verb of verbs) {
      if (verb === PathVerb.close) {
        addSegment(canvas, x, y, startX, startY, widthPx, 0);
        x = startX;
        y = startY;
        continue;
      }
      const userX = points[index] ?? 0;
      const userY = points[index + 1] ?? 0;
      index += 2;
      const nextX = a * userX + c * userY + e;
      const nextY = b * userX + d * userY + f;
      if (verb === PathVerb.move) {
        startX = nextX;
        startY = nextY;
      } else {
        addSegment(canvas, x, y, nextX, nextY, widthPx, dot);
      }
      x = nextX;
      y = nextY;
    }
    for (let row = canvas.top; row < canvas.bottom; row++) {
      for (let column = 0; column < canvas.width; column++) {
        const coverage = canvas.ink[row * canvas.width + column] ?? 0;
        if (coverage > 0) cover(surface, column, row, coverage, color, clip, paint);
      }
    }
  } finally {
    canvas.ink.fill(0, canvas.top * canvas.width, canvas.bottom * canvas.width);
  }
  return true;
}

function addSegment(
  canvas: Canvas,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  widthPx: number,
  dot: number,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const length = Math.sqrt(dx * dx + dy * dy);
  if (!Number.isFinite(length)) return;
  if (length === 0) {
    if (dot > 0) deposit(canvas, Math.floor(x0), Math.floor(y0), dot);
    return;
  }
  const steep = Math.abs(dy) > Math.abs(dx);
  const majorStart = steep ? y0 : x0;
  const minorStart = steep ? x0 : y0;
  const majorDelta = steep ? dy : dx;
  const slope = (steep ? dx : dy) / majorDelta;
  const stretch = length / Math.abs(majorDelta);
  const thickness = widthPx * stretch;
  const limit = steep ? canvas.height : canvas.width;
  const from = Math.max(0, Math.min(majorStart, majorStart + majorDelta));
  const to = Math.min(limit, Math.max(majorStart, majorStart + majorDelta));
  for (let cell = Math.floor(from); cell < to; cell++) {
    const near = Math.max(cell, from);
    const far = Math.min(cell + 1, to);
    const first = minorStart + (near - majorStart) * slope;
    const last = minorStart + (far - majorStart) * slope;
    const low = Math.min(first, last) - thickness / 2;
    const high = Math.max(first, last) + thickness / 2;
    const area = thickness * (far - near);
    const line = Math.floor(low);
    const share = high <= line + 1 ? 1 : (line + 1 - low) / (high - low);
    deposit(canvas, steep ? line : cell, steep ? cell : line, area * share);
    if (share < 1) {
      deposit(canvas, steep ? line + 1 : cell, steep ? cell : line + 1, area * (1 - share));
    }
  }
}

function deposit(canvas: Canvas, column: number, row: number, area: number): void {
  canvas.pending += 1;
  if (canvas.pending === PIXELS_PER_CHARGE) {
    canvas.pending = 0;
    canvas.charge?.(PIXELS_PER_CHARGE * PIXEL_WORK);
  }
  if (column < 0 || row < 0 || column >= canvas.width || row >= canvas.height) return;
  const index = row * canvas.width + column;
  canvas.ink[index] = (canvas.ink[index] ?? 0) + area;
  if (row < canvas.top) canvas.top = row;
  if (row >= canvas.bottom) canvas.bottom = row + 1;
}
