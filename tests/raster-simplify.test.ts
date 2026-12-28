import { describe, expect, test } from 'bun:test';
import { type DashResult, type DashStroke, dashSubpaths } from '../src/raster/dash.ts';
import type { Subpath } from '../src/raster/flatten.ts';
import type { Matrix } from '../src/raster/path.ts';
import { simplifySubpath } from '../src/raster/simplify.ts';

const TOLERANCE = 0.025;

function subpath(points: number[], closed = false): Subpath {
  return {
    points,
    smooth: new Uint8Array(points.length / 2),
    closed,
    hasSegment: true,
    zeroLengthDash: false,
    directionX: 0,
    directionY: 0,
  };
}

function circlePoints(radius: number, count: number): number[] {
  const points: number[] = [];
  for (let index = 0; index < count; index++) {
    const angle = (2 * Math.PI * index) / count;
    points.push(radius * Math.cos(angle), radius * Math.sin(angle));
  }
  return points;
}

describe('simplificar polilíneas', () => {
  test('un círculo de 70.000 puntos se queda en pocos y ninguna cuerda se aleja de él', () => {
    const { points } = simplifySubpath(subpath(circlePoints(100, 70_000)), TOLERANCE);
    expect(points.length / 2).toBeLessThan(300);
    for (let index = 0; index + 3 < points.length; index += 2) {
      const middleX = ((points[index] ?? 0) + (points[index + 2] ?? 0)) / 2;
      const middleY = ((points[index + 1] ?? 0) + (points[index + 3] ?? 0)) / 2;
      expect(100 - Math.hypot(middleX, middleY)).toBeLessThan(2 * TOLERANCE);
    }
  });

  test('conserva el principio, el final y las esquinas de una recta con muchos puntos', () => {
    const points: number[] = [];
    for (let step = 0; step <= 1000; step++) points.push(step / 100, 0);
    for (let step = 1; step <= 1000; step++) points.push(10, step / 100);
    const result = simplifySubpath(subpath(points), TOLERANCE).points;
    expect(result.length).toBe(6);
    expect(result.slice(0, 2)).toEqual([0, 0]);
    expect(Math.hypot((result[2] ?? 0) - 10, result[3] ?? 0)).toBeLessThanOrEqual(TOLERANCE);
    expect(result.slice(4)).toEqual([10, 10]);
  });

  test('una línea que vuelve sobre sí misma conserva la punta', () => {
    const points = [0, 0, 5, 0, 10, 0, 5, 0, 2, 0];
    expect(simplifySubpath(subpath(points), TOLERANCE).points).toEqual([0, 0, 10, 0, 2, 0]);
  });

  test('un zigzag mayor que la tolerancia no pierde vértices', () => {
    const points = [0, 0, 1, 0.2, 2, -0.2, 3, 0.2, 4, 0];
    expect(simplifySubpath(subpath(points), TOLERANCE).points).toEqual(points);
  });

  test('los vértices conservados mantienen su marca de curva', () => {
    const source = { ...subpath([0, 0, 1, 0, 2, 0, 2, 2]), smooth: new Uint8Array([0, 0, 1, 0]) };
    const result = simplifySubpath(source, TOLERANCE);
    expect(result.points).toEqual([0, 0, 2, 0, 2, 2]);
    expect([...result.smooth]).toEqual([0, 1, 0]);
  });

  test('una figura cerrada sigue cerrada y no se queda sin vértices', () => {
    const result = simplifySubpath(subpath(circlePoints(10, 5000), true), TOLERANCE);
    expect(result.closed).toBe(true);
    expect(result.points.length / 2).toBeGreaterThan(20);
    expect(result.points.length / 2).toBeLessThan(200);
  });
});

describe('guiones más finos que un píxel', () => {
  const identity: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

  function dashes(
    line: Subpath,
    lengths: readonly number[],
    matrix: Matrix = identity,
    cap: DashStroke['cap'] = 'butt',
    width = 1,
  ): DashResult {
    const stroke = {
      lengths,
      phase: 0,
      cap,
      width,
      scale: matrix.a,
      dashVerbs: 5,
      dotVerbs: 5,
      vertexVerbs: () => 5,
    };
    return dashSubpaths([line], stroke, matrix);
  }

  test('no se generan: la línea se conserva con su proporción de tinta', () => {
    const line = subpath([0, 0, 100, 0]);
    expect(dashes(line, [0.0003, 0.0009])).toEqual({
      kind: 'inked',
      ink: expect.closeTo(0.25, 10),
      visible: [],
      dense: [line],
      joins: [],
    });
  });

  test('la escala decide: el mismo patrón ampliado se dibuja guion a guion', () => {
    const line = subpath([0, 0, 1, 0]);
    const result = dashes(line, [0.01, 0.01], { ...identity, a: 1000, d: 1000 });
    expect(result.kind === 'plain' ? result.subpaths.length : 0).toBe(50);
  });

  test('un remate que tapa los huecos deja la línea entera', () => {
    const line = subpath([0, 0, 100, 0]);
    const result = dashes(line, [0.0007, 0.0007], identity, 'square', 20);
    expect(result).toEqual({ kind: 'plain', subpaths: [line] });
  });

  test('una tinta que redondea a continua se dibuja como un trazo continuo', () => {
    const line = subpath([0, 0, 100, 0]);
    const result = dashes(line, [0.01, 0.01], identity, 'round', 200);
    expect(result).toEqual({ kind: 'plain', subpaths: [line] });
  });

  test('un remate que tapa los huecos no une guiones que se distinguen', () => {
    const line = subpath([0, 0, 100, 0]);
    const result = dashes(line, [5, 5], identity, 'square', 20);
    expect(result.kind === 'plain' ? result.subpaths.length : 0).toBe(10);
  });
});
