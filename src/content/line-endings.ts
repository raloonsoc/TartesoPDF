import type { PdfObject } from '../cos/objects.ts';
import { arrayItems } from './annotation-values.ts';
import { type Point, writeEllipse, writePolyline } from './appearance-paths.ts';
import { cover, type Markup } from './markup-values.ts';

const ENDING_SCALE = 6;
const WING = Math.tan(Math.PI / 6);
const SLASH_LEAN = Math.tan(Math.PI / 6);
const HALF = 2;

type Endings = readonly [string, string];

export function readEndings(markup: Markup): Endings {
  const object: PdfObject = markup.annotation.entries.get('LE') ?? null;
  const items = arrayItems(markup.document, object) ?? [object];
  const names = items.slice(0, HALF).map((item) => {
    const value = markup.document.resolve(item);
    return value !== null && typeof value === 'object' && value.kind === 'name' ? value.value : '';
  });
  return [names[0] ?? '', names[1] ?? ''];
}

export function writeLineEnding(
  markup: Markup,
  style: string,
  tip: Point,
  from: Point,
  fill: string | undefined,
): void {
  const length = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (!(length > 0)) return;
  const size = Math.min(Math.max(markup.border.width, 1) * ENDING_SCALE, length);
  const u = { x: (tip.x - from.x) / length, y: (tip.y - from.y) / length };
  const at = (along: number, across: number): Point => ({
    x: tip.x + (u.x * along - u.y * across) * size,
    y: tip.y + (u.y * along + u.x * across) * size,
  });
  cover(markup, tip, size * HALF);
  const { builder } = markup;
  const open = (points: readonly Point[]): void => {
    writePolyline(builder, points);
    builder.write('S');
  };
  const closed = (): void => {
    builder.write('h');
    builder.write(fill === undefined ? 'S' : 'B');
  };
  const polygon = (points: readonly Point[]): void => {
    writePolyline(builder, points);
    closed();
  };
  switch (style) {
    case 'OpenArrow':
      open([at(-1, WING), tip, at(-1, -WING)]);
      return;
    case 'ClosedArrow':
      polygon([at(-1, WING), tip, at(-1, -WING)]);
      return;
    case 'ROpenArrow':
      open([at(1, WING), tip, at(1, -WING)]);
      return;
    case 'RClosedArrow':
      polygon([at(1, WING), tip, at(1, -WING)]);
      return;
    case 'Butt':
      open([at(0, 1 / HALF), at(0, -1 / HALF)]);
      return;
    case 'Slash':
      open([at(SLASH_LEAN / HALF, 1 / HALF), at(-SLASH_LEAN / HALF, -1 / HALF)]);
      return;
    case 'Square':
      polygon([at(0.5, 0.5), at(-0.5, 0.5), at(-0.5, -0.5), at(0.5, -0.5)]);
      return;
    case 'Diamond':
      polygon([at(0.5, 0), at(0, 0.5), at(-0.5, 0), at(0, -0.5)]);
      return;
    case 'Circle':
      writeEllipse(builder, tip, size / HALF, size / HALF);
      closed();
      return;
  }
}
