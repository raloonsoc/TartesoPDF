import { describe, expect, test } from 'bun:test';
import { computePageGeometry } from '../src/render/page-geometry.ts';
import {
  displayPointToPage,
  type PageGeometry,
  pagePointToDisplay,
  pageRectToDisplay,
} from '../viewer/client/page-geometry.ts';

const BOX = { left: 10, bottom: 20, right: 110, top: 70 };

describe('geometría de página para superposiciones', () => {
  test.each([0, 90, 180, 270] as const)(
    'convierte esquinas con /Rotate %i igual que el motor',
    (rotation) => {
      const engine = computePageGeometry(BOX, rotation, 2, 400);
      const geometry: PageGeometry = { cropBox: BOX, rotation, userUnit: 2 };
      const corners = [
        [BOX.left, BOX.bottom],
        [BOX.right, BOX.bottom],
        [BOX.left, BOX.top],
        [BOX.right, BOX.top],
      ] as const;
      for (const [x, y] of corners) {
        const point = pagePointToDisplay(geometry, x, y);
        const matrix = engine.matrix;
        const pixelX = matrix.a * x + matrix.c * y + matrix.e;
        const pixelY = matrix.b * x + matrix.d * y + matrix.f;
        expect(point.x).toBeCloseTo(pixelX / engine.widthPixels, 5);
        expect(point.y).toBeCloseTo(pixelY / engine.heightPixels, 5);
        const back = displayPointToPage(geometry, point.x, point.y);
        expect(back.x).toBeCloseTo(x, 5);
        expect(back.y).toBeCloseTo(y, 5);
      }
    },
  );

  test('normaliza un rectángulo con CropBox y rotación', () => {
    const geometry: PageGeometry = {
      cropBox: { left: 10, bottom: 20, right: 110, top: 70 },
      rotation: 90,
      userUnit: 3,
    };
    const rect = pageRectToDisplay(geometry, {
      left: 20,
      bottom: 30,
      right: 60,
      top: 50,
    });
    expect(rect.left).toBeCloseTo(0.2, 5);
    expect(rect.right).toBeCloseTo(0.6, 5);
    expect(rect.top).toBeCloseTo(0.1, 5);
    expect(rect.bottom).toBeCloseTo(0.5, 5);
  });
});
