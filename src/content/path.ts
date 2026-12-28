export const PathVerb = {
  move: 0,
  line: 1,
  quadratic: 2,
  cubic: 3,
  close: 4,
} as const;

export type Path = {
  readonly verbs: Uint8Array;
  readonly points: Float64Array;
};

export type PathBuilder = {
  verbs: Uint8Array;
  points: Float64Array;
  verbCount: number;
  pointCount: number;
};

const INITIAL_VERB_CAPACITY = 16;
const INITIAL_POINT_CAPACITY = 32;
const SMALL_PATH_VERBS = 16;

export function createPathBuilder(): PathBuilder {
  return {
    verbs: new Uint8Array(INITIAL_VERB_CAPACITY),
    points: new Float64Array(INITIAL_POINT_CAPACITY),
    verbCount: 0,
    pointCount: 0,
  };
}

export function resetPathBuilder(builder: PathBuilder): void {
  builder.verbCount = 0;
  builder.pointCount = 0;
}

export function buildPath(builder: PathBuilder): Path {
  const { verbCount, pointCount } = builder;
  if (verbCount > SMALL_PATH_VERBS) {
    return {
      verbs: builder.verbs.slice(0, verbCount),
      points: builder.points.slice(0, pointCount),
    };
  }
  const verbs = new Uint8Array(verbCount);
  const points = new Float64Array(pointCount);
  for (let index = 0; index < verbCount; index++) verbs[index] = builder.verbs[index] ?? 0;
  for (let index = 0; index < pointCount; index++) points[index] = builder.points[index] ?? 0;
  return { verbs, points };
}

export function lastPathVerb(builder: PathBuilder): number | undefined {
  if (builder.verbCount === 0) return undefined;
  return builder.verbs[builder.verbCount - 1];
}

export function replaceLastMove(builder: PathBuilder, x: number, y: number): void {
  builder.points[builder.pointCount - 2] = x;
  builder.points[builder.pointCount - 1] = y;
}

export function appendMove(builder: PathBuilder, x: number, y: number): void {
  ensureVerbCapacity(builder, 1);
  ensurePointCapacity(builder, 2);
  builder.verbs[builder.verbCount] = PathVerb.move;
  builder.verbCount += 1;
  builder.points[builder.pointCount] = x;
  builder.points[builder.pointCount + 1] = y;
  builder.pointCount += 2;
}

export function appendLine(builder: PathBuilder, x: number, y: number): void {
  ensureVerbCapacity(builder, 1);
  ensurePointCapacity(builder, 2);
  builder.verbs[builder.verbCount] = PathVerb.line;
  builder.verbCount += 1;
  builder.points[builder.pointCount] = x;
  builder.points[builder.pointCount + 1] = y;
  builder.pointCount += 2;
}

export function appendQuadratic(
  builder: PathBuilder,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): void {
  ensureVerbCapacity(builder, 1);
  ensurePointCapacity(builder, 4);
  builder.verbs[builder.verbCount] = PathVerb.quadratic;
  builder.verbCount += 1;
  builder.points[builder.pointCount] = x1;
  builder.points[builder.pointCount + 1] = y1;
  builder.points[builder.pointCount + 2] = x2;
  builder.points[builder.pointCount + 3] = y2;
  builder.pointCount += 4;
}

export function appendCubic(
  builder: PathBuilder,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  x3: number,
  y3: number,
): void {
  ensureVerbCapacity(builder, 1);
  ensurePointCapacity(builder, 6);
  builder.verbs[builder.verbCount] = PathVerb.cubic;
  builder.verbCount += 1;
  builder.points[builder.pointCount] = x1;
  builder.points[builder.pointCount + 1] = y1;
  builder.points[builder.pointCount + 2] = x2;
  builder.points[builder.pointCount + 3] = y2;
  builder.points[builder.pointCount + 4] = x3;
  builder.points[builder.pointCount + 5] = y3;
  builder.pointCount += 6;
}

export function appendClose(builder: PathBuilder): void {
  ensureVerbCapacity(builder, 1);
  builder.verbs[builder.verbCount] = PathVerb.close;
  builder.verbCount += 1;
}

function ensureVerbCapacity(builder: PathBuilder, extra: number): void {
  const needed = builder.verbCount + extra;
  while (builder.verbs.length < needed) {
    const grown = new Uint8Array(builder.verbs.length * 2);
    grown.set(builder.verbs);
    builder.verbs = grown;
  }
}

function ensurePointCapacity(builder: PathBuilder, extra: number): void {
  const needed = builder.pointCount + extra;
  while (builder.points.length < needed) {
    const grown = new Float64Array(builder.points.length * 2);
    grown.set(builder.points);
    builder.points = grown;
  }
}
