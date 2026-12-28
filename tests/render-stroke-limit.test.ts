import { expect, test } from 'bun:test';

import { IDENTITY } from '../src/content/matrix.ts';
import { PathVerb } from '../src/content/path.ts';
import { createSurface } from '../src/raster/surface.ts';
import { createRasterTarget } from '../src/render/raster-target.ts';

const SIDE = 20;
const STROKE_LIMIT = 2_000_000;

test('un trazo que no es fino se corta en dos millones de verbos y avisa una vez', () => {
  const verbs = new Uint8Array(STROKE_LIMIT + 2).fill(PathVerb.line);
  verbs[0] = PathVerb.move;
  const points = new Float64Array(verbs.length * 2);
  for (let index = 0; index < verbs.length; index++) points.set([18, 5], index * 2);
  points.set([2, 5], 0);
  points.set([18, 15], (STROKE_LIMIT + 1) * 2);
  const surface = createSurface(SIDE, SIDE, { red: 255, green: 255, blue: 255 });
  const messages: string[] = [];
  const target = createRasterTarget(
    surface,
    () => {},
    (message) => messages.push(message),
  );
  const style = {
    width: 3,
    cap: 'butt',
    join: 'miter',
    miterLimit: 10,
    dash: { lengths: [], phase: 0 },
  } as const;
  const black = { red: 0, green: 0, blue: 0 };

  target.strokePath({ verbs, points }, style, IDENTITY, black);
  target.strokePath({ verbs, points }, style, IDENTITY, black);

  const redAt = (x: number, y: number): number => surface.pixels[(y * SIDE + x) * 4] ?? -1;
  expect([redAt(10, 5), redAt(18, 12)]).toEqual([0, 255]);
  expect(messages).toEqual([
    'Un trazo supera el tope de 2000000 segmentos; se dibuja solo su principio',
  ]);
}, 60_000);
