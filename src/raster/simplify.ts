import type { Subpath } from './flatten.ts';

const MINIMUM_REDUCIBLE_POINTS = 3;
const FULL_TURN = 2 * Math.PI;

export function simplifySubpath(subpath: Subpath, tolerance: number): Subpath {
  const { points } = subpath;
  const count = points.length / 2;
  if (count < MINIMUM_REDUCIBLE_POINTS || !(tolerance > 0)) return subpath;

  const outputPoints: number[] = [points[0] ?? 0, points[1] ?? 0];
  const outputSmooth: number[] = [subpath.smooth[0] ?? 0];
  let anchor = 0;
  let hasSleeve = false;
  let reference = 0;
  let minimumTurn = 0;
  let maximumTurn = 0;
  let farthest = 0;

  for (let index = 1; index < count; index++) {
    let dx = (points[index * 2] ?? 0) - (points[anchor * 2] ?? 0);
    let dy = (points[index * 2 + 1] ?? 0) - (points[anchor * 2 + 1] ?? 0);
    let distance = Math.hypot(dx, dy);
    const turn = hasSleeve ? signedTurn(Math.atan2(dy, dx) - reference) : 0;

    const fits = turn >= minimumTurn && turn <= maximumTurn && distance >= farthest - tolerance;
    if (hasSleeve && !fits) {
      anchor = index - 1;
      outputPoints.push(points[anchor * 2] ?? 0, points[anchor * 2 + 1] ?? 0);
      outputSmooth.push(subpath.smooth[anchor] ?? 0);
      dx = (points[index * 2] ?? 0) - (points[anchor * 2] ?? 0);
      dy = (points[index * 2 + 1] ?? 0) - (points[anchor * 2 + 1] ?? 0);
      distance = Math.hypot(dx, dy);
      hasSleeve = false;
    }
    if (distance <= tolerance) continue;

    const margin = Math.asin(tolerance / distance);
    if (!hasSleeve) {
      hasSleeve = true;
      reference = Math.atan2(dy, dx);
      minimumTurn = -margin;
      maximumTurn = margin;
      farthest = distance;
      continue;
    }
    minimumTurn = Math.max(minimumTurn, turn - margin);
    maximumTurn = Math.min(maximumTurn, turn + margin);
    farthest = Math.max(farthest, distance);
  }

  const last = count - 1;
  outputPoints.push(points[last * 2] ?? 0, points[last * 2 + 1] ?? 0);
  outputSmooth.push(subpath.smooth[last] ?? 0);
  return { ...subpath, points: outputPoints, smooth: Uint8Array.from(outputSmooth) };
}

function signedTurn(angle: number): number {
  if (angle > Math.PI) return angle - FULL_TURN;
  if (angle < -Math.PI) return angle + FULL_TURN;
  return angle;
}
