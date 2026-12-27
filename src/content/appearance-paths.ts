import type { AppearanceBuilder } from './generated-appearance.ts';

const CIRCLE_KAPPA = 0.5522847498;

export type Point = { readonly x: number; readonly y: number };

export function writePolyline(builder: AppearanceBuilder, points: readonly Point[]): void {
  for (const [index, point] of points.entries()) {
    builder.operator(index === 0 ? 'm' : 'l', point.x, point.y);
  }
}

export function writeEllipse(
  builder: AppearanceBuilder,
  center: Point,
  radiusX: number,
  radiusY: number,
): void {
  const { x, y } = center;
  const kx = radiusX * CIRCLE_KAPPA;
  const ky = radiusY * CIRCLE_KAPPA;
  builder.operator('m', x + radiusX, y);
  builder.operator('c', x + radiusX, y + ky, x + kx, y + radiusY, x, y + radiusY);
  builder.operator('c', x - kx, y + radiusY, x - radiusX, y + ky, x - radiusX, y);
  builder.operator('c', x - radiusX, y - ky, x - kx, y - radiusY, x, y - radiusY);
  builder.operator('c', x + kx, y - radiusY, x + radiusX, y - ky, x + radiusX, y);
  builder.write('h');
}
