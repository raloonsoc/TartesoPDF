import { type Path, PathVerb } from './path.ts';

const COORDINATES: readonly number[] = [2, 2, 4, 6, 0];

export function* strokeBatches(path: Path, maxVerbs: number): Generator<Path> {
  if (path.verbs.length <= maxVerbs) {
    yield path;
    return;
  }
  const verbs: number[] = [];
  const points: number[] = [];
  let offset = 0;
  let startX = 0;
  let startY = 0;
  let x = 0;
  let y = 0;
  let holdsStart = false;
  for (const verb of path.verbs) {
    if (verbs.length >= maxVerbs) {
      yield { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
      verbs.length = 0;
      points.length = 0;
      holdsStart = false;
    }
    if (verbs.length === 0 && verb !== PathVerb.move) {
      verbs.push(PathVerb.move);
      points.push(x, y);
    }
    const count = COORDINATES[verb] ?? 0;
    if (verb === PathVerb.close) {
      if (holdsStart) verbs.push(PathVerb.close);
      else {
        verbs.push(PathVerb.line);
        points.push(startX, startY);
      }
      x = startX;
      y = startY;
      continue;
    }
    for (let index = 0; index < count; index++) points.push(path.points[offset + index] ?? 0);
    verbs.push(verb);
    offset += count;
    x = path.points[offset - 2] ?? 0;
    y = path.points[offset - 1] ?? 0;
    if (verb === PathVerb.move) {
      startX = x;
      startY = y;
      holdsStart = true;
    }
  }
  if (verbs.length > 0) {
    yield { verbs: Uint8Array.from(verbs), points: Float64Array.from(points) };
  }
}
