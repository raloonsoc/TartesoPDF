import { type Point, writePolyline } from './appearance-paths.ts';
import { annotationColor, coordinates, cover, type Markup, writeOpacity } from './markup-values.ts';

const MAX_QUADS = 10_000;

const QUAD_POINTS = 4;
const QUAD_VALUES = QUAD_POINTS * 2;
const LINE_FRACTION = 14;
const MIN_LINE_WIDTH = 0.5;
const WAVE_FRACTION = 6;
const MAX_WAVES = 1000;
const HALF = 2;
const DEFAULT_HIGHLIGHT = '1 1 0 rg';
const DEFAULT_LINE = '0 0 0 RG';

type TextMarkupKind = 'Highlight' | 'Underline' | 'StrikeOut' | 'Squiggly';

type Quad = {
  readonly bottomLeft: Point;
  readonly bottomRight: Point;
  readonly topLeft: Point;
  readonly topRight: Point;
};

export function writeTextMarkup(markup: Markup, kind: TextMarkupKind): void {
  const quads = readQuads(markup);
  for (const quad of quads) for (const point of Object.values(quad)) cover(markup, point, 1);
  if (kind === 'Highlight') writeHighlight(markup, quads);
  else writeLines(markup, kind, quads);
}

function readQuads(markup: Markup): readonly Quad[] {
  const object = markup.annotation.entries.get('QuadPoints') ?? null;
  const points = coordinates(markup, object, MAX_QUADS * QUAD_VALUES);
  const quads: Quad[] = [];
  for (let index = 0; index + QUAD_POINTS <= points.length; index += QUAD_POINTS) {
    const [first, second, third, fourth] = points.slice(index, index + QUAD_POINTS);
    if (first === undefined || second === undefined) continue;
    if (third === undefined || fourth === undefined) continue;
    quads.push(orientedQuad(first, second, third, fourth));
  }
  if (quads.length > 0) return quads;
  const { left, bottom, width, height } = markup.rectangle;
  return [
    {
      bottomLeft: { x: left, y: bottom },
      bottomRight: { x: left + width, y: bottom },
      topLeft: { x: left, y: bottom + height },
      topRight: { x: left + width, y: bottom + height },
    },
  ];
}

function orientedQuad(first: Point, second: Point, third: Point, fourth: Point): Quad {
  const counterclockwise =
    (second.x - first.x) * (fourth.x - third.x) + (second.y - first.y) * (fourth.y - third.y) < 0;
  if (counterclockwise) {
    return { bottomLeft: first, bottomRight: second, topRight: third, topLeft: fourth };
  }
  return { topLeft: first, topRight: second, bottomLeft: third, bottomRight: fourth };
}

function writeHighlight(markup: Markup, quads: readonly Quad[]): void {
  const color = annotationColor(markup, 'C', 'fill', DEFAULT_HIGHLIGHT);
  if (color === undefined) return;
  const { builder } = markup;
  writeOpacity(markup, 'Multiply');
  builder.write(color);
  for (const quad of quads) {
    writePolyline(builder, [quad.bottomLeft, quad.bottomRight, quad.topRight, quad.topLeft]);
    builder.write('h');
  }
  builder.write('f');
}

function writeLines(markup: Markup, kind: TextMarkupKind, quads: readonly Quad[]): void {
  const color = annotationColor(markup, 'C', 'stroke', DEFAULT_LINE);
  if (color === undefined) return;
  const { builder } = markup;
  writeOpacity(markup);
  builder.write(color);
  let waves = MAX_WAVES;
  for (const quad of quads) {
    const height = distance(quad.bottomLeft, quad.topLeft);
    if (!(height > 0)) continue;
    const width = Math.max(height / LINE_FRACTION, MIN_LINE_WIDTH);
    builder.operator('w', width);
    const level = kind === 'StrikeOut' ? 1 / HALF : width / HALF / height;
    const start = between(quad.bottomLeft, quad.topLeft, level);
    const end = between(quad.bottomRight, quad.topRight, level);
    if (kind === 'Squiggly') waves -= writeWave(markup, quad, start, end, waves);
    else writePolyline(builder, [start, end]);
    builder.write('S');
  }
}

function writeWave(
  markup: Markup,
  quad: Quad,
  start: Point,
  end: Point,
  available: number,
): number {
  const height = distance(quad.bottomLeft, quad.topLeft);
  const half = height / WAVE_FRACTION;
  const length = distance(start, end);
  const steps = Math.min(Math.ceil(length / half), available);
  const rise = 1 / WAVE_FRACTION;
  const points: Point[] = [start];
  for (let step = 1; step <= steps; step += 1) {
    const along = between(start, end, step / steps);
    const up = step % HALF === 1 ? rise : 0;
    points.push({
      x: along.x + (quad.topLeft.x - quad.bottomLeft.x) * up,
      y: along.y + (quad.topLeft.y - quad.bottomLeft.y) * up,
    });
  }
  writePolyline(markup.builder, points);
  return steps;
}

function between(from: Point, to: Point, fraction: number): Point {
  return { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction };
}

function distance(from: Point, to: Point): number {
  return Math.hypot(to.x - from.x, to.y - from.y);
}
