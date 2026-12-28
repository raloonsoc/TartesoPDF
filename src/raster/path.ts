import { RasterError } from './raster-error.ts';

export const PathVerb = { move: 0, line: 1, quadratic: 2, cubic: 3, close: 4 } as const;

export type Path = {
  readonly verbs: Uint8Array;
  readonly points: Float64Array;
};

export type Matrix = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly e: number;
  readonly f: number;
};

const POINT_COUNTS: Readonly<Record<number, number>> = {
  [PathVerb.move]: 1,
  [PathVerb.line]: 1,
  [PathVerb.quadratic]: 2,
  [PathVerb.cubic]: 3,
  [PathVerb.close]: 0,
};

export function validatePath(path: Path): void {
  let pointCount = 0;
  for (const verb of path.verbs) {
    const count = POINT_COUNTS[verb];
    if (count === undefined) throw new RasterError(`El path contiene el verbo desconocido ${verb}`);
    pointCount += count;
  }
  if (pointCount * 2 !== path.points.length) {
    throw new RasterError('El número de puntos del path no coincide con sus verbos');
  }
}

export function transformPath(path: Path, matrix: Matrix): Path {
  validatePath(path);
  const { a, b, c, d, e, f } = matrix;
  const points = new Float64Array(path.points.length);
  for (let index = 0; index < points.length; index += 2) {
    const x = path.points[index] ?? 0;
    const y = path.points[index + 1] ?? 0;
    points[index] = a * x + c * y + e;
    points[index + 1] = b * x + d * y + f;
  }
  return { verbs: new Uint8Array(path.verbs), points };
}

const VERB_COORDINATES: readonly number[] = [2, 2, 4, 6, 0];

export function leadingPath({ verbs, points }: Path, count: number): Path {
  let coordinates = 0;
  for (let index = 0; index < count; index++) {
    coordinates += VERB_COORDINATES[verbs[index] ?? PathVerb.close] ?? 0;
  }
  return { verbs: verbs.subarray(0, count), points: points.subarray(0, coordinates) };
}
