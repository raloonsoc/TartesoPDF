import { expect, test } from 'bun:test';
import { PathVerb, type Path } from '../src/raster/path.ts';
import { strokeBatches } from '../src/raster/stroke-batches.ts';

const shape: Path = {
  verbs: Uint8Array.from([
    PathVerb.move,
    PathVerb.line,
    PathVerb.line,
    PathVerb.close,
    PathVerb.move,
    PathVerb.cubic,
  ]),
  points: Float64Array.from([1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7]),
};

function described(path: Path): [number[], number[]] {
  return [[...path.verbs], [...path.points]];
}

test('un trazado que cabe va en una sola tanda', () => {
  expect([...strokeBatches(shape, 6)]).toEqual([shape]);
});

test('reparte un trazado en tandas y, al partir un subtrazado, repite su último punto', () => {
  expect([...strokeBatches(shape, 2)].map(described)).toEqual([
    [
      [PathVerb.move, PathVerb.line],
      [1, 1, 2, 2],
    ],
    [
      [PathVerb.move, PathVerb.line],
      [2, 2, 3, 3],
    ],
    [
      [PathVerb.move, PathVerb.line],
      [3, 3, 1, 1],
    ],
    [
      [PathVerb.move, PathVerb.cubic],
      [4, 4, 5, 5, 6, 6, 7, 7],
    ],
  ]);
});
