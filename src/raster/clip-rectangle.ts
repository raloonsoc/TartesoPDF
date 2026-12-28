import { type Path, PathVerb } from './path.ts';

const INTEGER_EPSILON = 1e-7;

export type Rectangle = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export function isNearInteger(value: number): boolean {
  return Math.abs(value - Math.round(value)) <= INTEGER_EPSILON;
}

export function covers(outer: Rectangle, inner: Rectangle): boolean {
  return (
    outer.left <= inner.left &&
    outer.top <= inner.top &&
    outer.right >= inner.right &&
    outer.bottom >= inner.bottom
  );
}

export function detectAxisAlignedRectangle(path: Path): Rectangle | undefined {
  const verbs = path.verbs;
  const points = path.points;
  if (verbs.length < 4 || verbs[0] !== PathVerb.move) return undefined;
  const xs: number[] = [];
  const ys: number[] = [];
  let pointIndex = 0;
  let closed = false;
  for (let verbIndex = 0; verbIndex < verbs.length; verbIndex++) {
    const verb = verbs[verbIndex] ?? PathVerb.close;
    if (closed) return undefined;
    if (verb === PathVerb.move) {
      if (verbIndex !== 0) return undefined;
      const x = points[pointIndex] ?? 0;
      const y = points[pointIndex + 1] ?? 0;
      pointIndex += 2;
      xs.push(x);
      ys.push(y);
      continue;
    }
    if (verb === PathVerb.line) {
      const x = points[pointIndex] ?? 0;
      const y = points[pointIndex + 1] ?? 0;
      pointIndex += 2;
      xs.push(x);
      ys.push(y);
      continue;
    }
    if (verb === PathVerb.close) {
      closed = true;
      continue;
    }
    return undefined;
  }
  const count = xs.length;
  if (count < 4) return undefined;
  const dedupX: number[] = [];
  const dedupY: number[] = [];
  for (let index = 0; index < count; index++) {
    const x = xs[index] ?? 0;
    const y = ys[index] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
    const lastX = dedupX[dedupX.length - 1];
    const lastY = dedupY[dedupY.length - 1];
    if (lastX === x && lastY === y) continue;
    dedupX.push(x);
    dedupY.push(y);
  }
  if (dedupX.length > 1) {
    const firstX = dedupX[0];
    const firstY = dedupY[0];
    const lastX = dedupX[dedupX.length - 1];
    const lastY = dedupY[dedupY.length - 1];
    if (firstX === lastX && firstY === lastY) {
      dedupX.pop();
      dedupY.pop();
    }
  }
  if (dedupX.length !== 4) return undefined;
  let minX = dedupX[0] ?? 0;
  let maxX = minX;
  let minY = dedupY[0] ?? 0;
  let maxY = minY;
  for (let index = 1; index < 4; index++) {
    const x = dedupX[index] ?? 0;
    const y = dedupY[index] ?? 0;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxX > minX) || !(maxY > minY)) return undefined;
  let cornerMask = 0;
  for (let index = 0; index < 4; index++) {
    const x = dedupX[index] ?? 0;
    const y = dedupY[index] ?? 0;
    const onX = x === minX ? 0 : x === maxX ? 1 : -1;
    const onY = y === minY ? 0 : y === maxY ? 1 : -1;
    if (onX < 0 || onY < 0) return undefined;
    const bit = 1 << (onY * 2 + onX);
    if ((cornerMask & bit) !== 0) return undefined;
    cornerMask |= bit;
    const next = (index + 1) % 4;
    const nextX = dedupX[next] ?? 0;
    const nextY = dedupY[next] ?? 0;
    if (x !== nextX && y !== nextY) return undefined;
  }
  if (cornerMask !== 0b1111) return undefined;
  return { left: minX, top: minY, right: maxX, bottom: maxY };
}
