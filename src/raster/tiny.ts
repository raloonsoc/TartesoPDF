import { type Clip, clipCoverageAt } from './clip-region.ts';
import { compositePixel, type PaintOptions } from './composite.ts';
import { type Matrix, type Path, PathVerb } from './path.ts';
import { blendsPlainly, pixelMemory, pixelOperations } from './pixel-module.ts';
import { packWord } from './pixel-words.ts';
import { circleSides } from './shape.ts';
import type { StrokeStyle } from './stroke.ts';
import { type Color, paintsRow, type Surface } from './surface.ts';

const MAX_CHANNEL = 255;
const CHANNELS = 4;
const MAX_EXTENT_PX = 1;
const MAX_FILL_VERTICES = 4;
const MAX_POLYGON = 64;
const HAIRLINE_HALF_WIDTH = 0.5;

const polygon = new Float64Array(MAX_POLYGON * 2);
const left = new Float64Array(MAX_POLYGON * 2);
const top = new Float64Array(MAX_POLYGON * 2);
const corner = new Float64Array(MAX_POLYGON * 2);
let vertices = 0;

export function fillTiny(
  surface: Surface,
  path: Path,
  matrix: Matrix,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
): boolean {
  const { verbs, points } = path;
  if (verbs.length < 3 || verbs[0] !== PathVerb.move) return false;
  const count = verbs[verbs.length - 1] === PathVerb.close ? verbs.length - 1 : verbs.length;
  if (count < 3 || count > MAX_FILL_VERTICES || points.length !== count * 2) return false;
  for (let index = 1; index < count; index++) {
    if (verbs[index] !== PathVerb.line) return false;
  }
  vertices = 0;
  for (let index = 0; index < count; index++) {
    addVertex(points[index * 2] ?? Number.NaN, points[index * 2 + 1] ?? Number.NaN);
  }
  const painted = paintInModule(surface, false, matrix, color, clip, paint);
  if (painted !== undefined) return painted;
  applyMatrix(matrix);
  if (!isConvex()) return false;
  return paintPolygon(surface, color, clip, paint);
}

export function strokeTiny(
  surface: Surface,
  path: Path,
  style: StrokeStyle,
  matrix: Matrix,
  color: Color,
  clip?: Clip,
  paint?: PaintOptions,
): boolean {
  const { verbs, points } = path;
  if (verbs.length !== 2 || verbs[0] !== PathVerb.move || verbs[1] !== PathVerb.line) return false;
  if (points.length !== 4 || style.dash.lengths.length > 0) return false;
  if (!Number.isFinite(style.width) || style.width < 0) return false;
  let x0 = points[0] ?? Number.NaN;
  let y0 = points[1] ?? Number.NaN;
  let x1 = points[2] ?? Number.NaN;
  let y1 = points[3] ?? Number.NaN;
  let { a, b, c, d, e, f } = matrix;
  let halfWidth = style.width / 2;
  let radius = halfWidth * largestScale(matrix);
  if (style.width === 0) {
    [x0, y0] = [a * x0 + c * y0 + e, b * x0 + d * y0 + f];
    [x1, y1] = [a * x1 + c * y1 + e, b * x1 + d * y1 + f];
    [a, b, c, d, e, f] = [1, 0, 0, 1, 0, 0];
    halfWidth = HAIRLINE_HALF_WIDTH;
    radius = HAIRLINE_HALF_WIDTH;
  }
  if (!(radius <= MAX_EXTENT_PX)) return false;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const length = Math.sqrt(dx * dx + dy * dy);
  if (!Number.isFinite(length)) return false;
  vertices = 0;
  if (length === 0) {
    if (style.cap !== 'round') return true;
    const sides = circleSides(radius);
    for (let index = 0; index < sides; index++) {
      const angle = (index / sides) * Math.PI * 2;
      addVertex(x0 + halfWidth * Math.cos(angle), y0 + halfWidth * Math.sin(angle));
    }
  } else {
    const alongX = dx / length;
    const alongY = dy / length;
    const normalX = -alongY * halfWidth;
    const normalY = alongX * halfWidth;
    const reach = style.cap === 'square' ? halfWidth : 0;
    const startX = x0 - alongX * reach;
    const startY = y0 - alongY * reach;
    const endX = x1 + alongX * reach;
    const endY = y1 + alongY * reach;
    addVertex(startX + normalX, startY + normalY);
    addVertex(endX + normalX, endY + normalY);
    if (style.cap === 'round') addHalfCircle(x1, y1, -alongY, alongX, halfWidth, radius);
    addVertex(endX - normalX, endY - normalY);
    addVertex(startX - normalX, startY - normalY);
    if (style.cap === 'round') addHalfCircle(x0, y0, alongY, -alongX, halfWidth, radius);
  }
  const placement = { a, b, c, d, e, f };
  const painted = paintInModule(surface, true, placement, color, clip, paint);
  if (painted !== undefined) return painted;
  applyMatrix(placement);
  return paintPolygon(surface, color, clip, paint);
}

function paintInModule(
  surface: Surface,
  convex: boolean,
  { a, b, c, d, e, f }: Matrix,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): boolean | undefined {
  if (!blendsPlainly(paint)) return undefined;
  const target = pixelMemory(surface);
  if (target === undefined) return undefined;
  for (let index = 0; index < vertices * 2; index++) target.points[index] = polygon[index] ?? 0;
  const { width, height, stripes } = surface;
  target.clip = clip;
  const painted = pixelOperations(target).paintTiny(
    vertices,
    convex ? 1 : 0,
    a,
    b,
    c,
    d,
    e,
    f,
    packWord(color.red, color.green, color.blue, 0),
    paint?.opacity ?? 1,
    width,
    height,
    clip?.left ?? 0,
    clip?.top ?? 0,
    clip?.right ?? width,
    clip?.bottom ?? height,
    stripes?.index ?? 0,
    stripes?.count ?? 1,
    stripes?.offset ?? 0,
    clip?.mask === undefined ? 0 : 1,
  );
  target.clip = undefined;
  return painted === 1;
}

function addVertex(x: number, y: number): void {
  polygon[vertices * 2] = x;
  polygon[vertices * 2 + 1] = y;
  vertices++;
}

function applyMatrix({ a, b, c, d, e, f }: Matrix): void {
  for (let index = 0; index < vertices; index++) {
    const x = polygon[index * 2] ?? 0;
    const y = polygon[index * 2 + 1] ?? 0;
    polygon[index * 2] = a * x + c * y + e;
    polygon[index * 2 + 1] = b * x + d * y + f;
  }
}

function addHalfCircle(
  centerX: number,
  centerY: number,
  fromX: number,
  fromY: number,
  halfWidth: number,
  radius: number,
): void {
  const segments = Math.max(1, Math.ceil(circleSides(radius) / 2));
  const step = -Math.PI / segments;
  const turnX = Math.cos(step);
  const turnY = Math.sin(step);
  let x = fromX;
  let y = fromY;
  for (let index = 1; index < segments; index++) {
    const turned = x * turnX - y * turnY;
    y = x * turnY + y * turnX;
    x = turned;
    addVertex(centerX + halfWidth * x, centerY + halfWidth * y);
  }
}

function largestScale(matrix: Matrix): number {
  const first = matrix.a * matrix.a + matrix.b * matrix.b;
  const second = matrix.c * matrix.c + matrix.d * matrix.d;
  const cross = matrix.a * matrix.c + matrix.b * matrix.d;
  const difference = first - second;
  return Math.sqrt((first + second + Math.sqrt(difference * difference + 4 * cross * cross)) / 2);
}

function isConvex(): boolean {
  let positive = false;
  let negative = false;
  for (let index = 0; index < vertices; index++) {
    const next = (index + 1) % vertices;
    const after = (index + 2) % vertices;
    const turn =
      ((polygon[next * 2] ?? 0) - (polygon[index * 2] ?? 0)) *
        ((polygon[after * 2 + 1] ?? 0) - (polygon[next * 2 + 1] ?? 0)) -
      ((polygon[next * 2 + 1] ?? 0) - (polygon[index * 2 + 1] ?? 0)) *
        ((polygon[after * 2] ?? 0) - (polygon[next * 2] ?? 0));
    if (turn > 0) positive = true;
    if (turn < 0) negative = true;
  }
  return !(positive && negative);
}

function paintPolygon(
  surface: Surface,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): boolean {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < vertices; index++) {
    const x = polygon[index * 2] ?? Number.NaN;
    const y = polygon[index * 2 + 1] ?? Number.NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!(maxX - minX <= MAX_EXTENT_PX && maxY - minY <= MAX_EXTENT_PX)) return false;
  const column = Math.floor(minX);
  const row = Math.floor(minY);
  const total = area(polygon, vertices);
  const splitX = column + 1;
  const splitY = row + 1;
  if (maxX <= splitX && maxY <= splitY) {
    cover(surface, column, row, total, color, clip, paint);
    return true;
  }
  const leftCount = clipBelow(polygon, vertices, left, 0, splitX);
  const topCount = clipBelow(polygon, vertices, top, 1, splitY);
  const cornerCount = clipBelow(left, leftCount, corner, 1, splitY);
  const leftArea = area(left, leftCount);
  const topArea = area(top, topCount);
  const cornerArea = area(corner, cornerCount);
  cover(surface, column, row, cornerArea, color, clip, paint);
  cover(surface, column + 1, row, topArea - cornerArea, color, clip, paint);
  cover(surface, column, row + 1, leftArea - cornerArea, color, clip, paint);
  cover(surface, column + 1, row + 1, total - leftArea - topArea + cornerArea, color, clip, paint);
  return true;
}

function clipBelow(
  source: Float64Array,
  count: number,
  target: Float64Array,
  axis: 0 | 1,
  limit: number,
): number {
  let written = 0;
  for (let index = 0; index < count; index++) {
    const next = index + 1 === count ? 0 : index + 1;
    const x = source[index * 2] ?? 0;
    const y = source[index * 2 + 1] ?? 0;
    const nextX = source[next * 2] ?? 0;
    const nextY = source[next * 2 + 1] ?? 0;
    const value = axis === 0 ? x : y;
    const nextValue = axis === 0 ? nextX : nextY;
    if (value <= limit) {
      target[written * 2] = x;
      target[written * 2 + 1] = y;
      written++;
    }
    if (value <= limit !== nextValue <= limit) {
      const part = (limit - value) / (nextValue - value);
      target[written * 2] = x + (nextX - x) * part;
      target[written * 2 + 1] = y + (nextY - y) * part;
      written++;
    }
  }
  return written;
}

function area(points: Float64Array, count: number): number {
  const originX = points[0] ?? 0;
  const originY = points[1] ?? 0;
  let twice = 0;
  for (let index = 1; index + 1 < count; index++) {
    twice +=
      ((points[index * 2] ?? 0) - originX) * ((points[index * 2 + 3] ?? 0) - originY) -
      ((points[index * 2 + 2] ?? 0) - originX) * ((points[index * 2 + 1] ?? 0) - originY);
  }
  return Math.abs(twice) / 2;
}

export function cover(
  surface: Surface,
  column: number,
  row: number,
  coverage: number,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
): void {
  if (!(coverage > 0)) return;
  if (column < 0 || row < 0 || column >= surface.width || row >= surface.height) return;
  if (!paintsRow(surface, row)) return;
  let effective = Math.min(coverage, 1);
  if (clip !== undefined) {
    if (column < clip.left || column >= clip.right || row < clip.top || row >= clip.bottom) return;
    if (clip.mask !== undefined) effective *= clipCoverageAt(clip, column, row);
    if (effective <= 0) return;
  }
  if (coverage >= 1 && paint === undefined && clip?.mask === undefined) {
    const offset = (row * surface.width + column) * CHANNELS;
    surface.pixels[offset] = color.red;
    surface.pixels[offset + 1] = color.green;
    surface.pixels[offset + 2] = color.blue;
    surface.pixels[offset + 3] = MAX_CHANNEL;
    return;
  }
  compositePixel(
    surface,
    column,
    row,
    color.red / MAX_CHANNEL,
    color.green / MAX_CHANNEL,
    color.blue / MAX_CHANNEL,
    1,
    effective,
    paint,
    effective,
    Math.min(coverage, 1),
  );
}
