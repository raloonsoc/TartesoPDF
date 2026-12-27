import { describe, expect, test } from 'bun:test';
import { decodeJpeg, type JpegImage } from '../src/images/jpeg.ts';
import { bytesFromBase64, PROGRESSIVE_SMOOTH_420 } from './jpeg-fixtures.ts';
import { buildProgressiveJpeg, type JpegPlane } from './jpeg-progressive-builder.ts';

const SIDE = 40;
const BLOCK_AREA = 64;
const MAX_ROUNDING_ERROR = 1;

function noise(seed: number): number {
  return (Math.imul(seed, 0x9e3779b1) >>> 8) % 251;
}

function blockOf(x: number, y: number, component: number): Int32Array {
  const block = new Int32Array(BLOCK_AREA);
  block[0] = ((noise(x * 7 + y * 13 + component) % 17) - 8) * 16;
  for (let index = 1; index < BLOCK_AREA; index++) {
    const value = noise(index + x * 67 + y * 521 + component * 4099);
    if (value < 60) block[index] = (value % 2 === 0 ? 1 : -1) * ((value % 11) + 1);
  }
  return block;
}

function plane(component: number): JpegPlane {
  return { h: 1, v: 1, block: (x, y) => blockOf(x, y, component) };
}

function expectedSample(x: number, y: number, points: number): number {
  const block = blockOf(Math.floor(x / points), Math.floor(y / points), 0);
  let sum = 0;
  for (let v = 0; v < points; v++) {
    for (let u = 0; u < points; u++) {
      const cu = u === 0 ? Math.SQRT1_2 : 1;
      const cv = v === 0 ? Math.SQRT1_2 : 1;
      sum +=
        0.25 *
        cu *
        cv *
        (block[v * 8 + u] ?? 0) *
        Math.cos(((2 * (x % points) + 1) * u * Math.PI) / (2 * points)) *
        Math.cos(((2 * (y % points) + 1) * v * Math.PI) / (2 * points));
    }
  }
  return Math.min(255, Math.max(0, Math.round(sum + 128)));
}

function samplesOf(image: JpegImage): Uint8Array {
  const output = new Uint8Array(image.width * image.height * image.components);
  const rows = image.rows();
  let offset = 0;
  for (let row = rows.next(); !row.done; row = rows.next()) {
    output.set(row.value, offset);
    offset += row.value.length;
  }
  expect(offset).toBe(output.length);
  return output;
}

function boxReduced(image: JpegImage, factor: number): number[] {
  const full = samplesOf(image);
  const width = Math.ceil(image.width / factor);
  const height = Math.ceil(image.height / factor);
  const output: number[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let component = 0; component < image.components; component++) {
        let sum = 0;
        let count = 0;
        for (let j = y * factor; j < Math.min(image.height, (y + 1) * factor); j++) {
          for (let i = x * factor; i < Math.min(image.width, (x + 1) * factor); i++) {
            sum += full[(j * image.width + i) * image.components + component] ?? 0;
            count += 1;
          }
        }
        output.push(sum / count);
      }
    }
  }
  return output;
}

function scaled(data: Uint8Array, width: number, height: number): JpegImage {
  return decodeJpeg(data, undefined, { width, height, reduceFrom: 0 });
}

describe('decodificación de JPEG progresivo a escala', () => {
  const data = buildProgressiveJpeg({ width: SIDE, height: SIDE, planes: [plane(0)] });

  test('reproduce con los refinamientos los coeficientes a tamaño completo', () => {
    const output = samplesOf(decodeJpeg(data));

    for (let y = 0; y < SIDE; y++) {
      for (let x = 0; x < SIDE; x++) {
        const difference = Math.abs((output[y * SIDE + x] ?? 0) - expectedSample(x, y, 8));
        expect(difference).toBeLessThanOrEqual(MAX_ROUNDING_ERROR);
      }
    }
  });

  test.each([
    ['1/2', 4],
    ['1/4', 2],
    ['1/8', 1],
  ])('a %s no desincroniza los refinamientos AC', (_name, points) => {
    const side = (SIDE * points) / 8;
    const image = scaled(data, side, side);

    expect([image.width, image.height]).toEqual([side, side]);
    const output = samplesOf(image);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const difference = Math.abs((output[y * side + x] ?? 0) - expectedSample(x, y, points));
        expect(difference).toBeLessThanOrEqual(MAX_ROUNDING_ERROR);
      }
    }
  });

  test('nunca queda por debajo del tamaño que se dibuja', () => {
    expect(scaled(data, 21, 3).width).toBe(SIDE);
    expect(scaled(data, 20, 20).width).toBe(20);
    expect(scaled(data, 3, 11).width).toBe(SIDE / 2);
    expect(scaled(data, 1, 1).width).toBe(SIDE / 8);
    expect(scaled(data, 0, 0).width).toBe(SIDE / 8);
  });

  test('no reserva coeficientes para un fichero pequeño que declara una imagen enorme', () => {
    const forged = buildProgressiveJpeg({
      width: 8,
      height: 8,
      planes: [plane(0), plane(1), plane(2)],
    });
    const frame = forged.findIndex((byte, index) => byte === 0xff && forged[index + 1] === 0xc2);
    forged.set([0x9c, 0x40, 0x9c, 0x40], frame + 5);

    const image = scaled(forged, 1, 1);

    expect(() => image.rows().next()).toThrow('límite de coeficientes');
  });

  test('a tamaño natural o ampliada entrega los mismos píxeles', () => {
    expect(samplesOf(scaled(data, SIDE, SIDE))).toEqual(samplesOf(decodeJpeg(data)));
    expect(samplesOf(scaled(data, 500, 500))).toEqual(samplesOf(decodeJpeg(data)));
  });

  test('una imagen corriente no se reduce', () => {
    const image = decodeJpeg(data, undefined, { width: 5, height: 5 });

    expect([image.width, image.height]).toEqual([SIDE, SIDE]);
  });

  // Tolerancia frente a la decodificación completa promediada: error medio
  // de 3 niveles y máximo de 24 sobre 255, por descartar frecuencias altas.
  test('se parece a la decodificación completa reducida', () => {
    const smooth = bytesFromBase64(PROGRESSIVE_SMOOTH_420);
    for (const factor of [2, 4, 8]) {
      const image = scaled(smooth, 40 / factor, 24 / factor);
      const expected = boxReduced(decodeJpeg(smooth), factor);
      const output = samplesOf(image);
      const errors = expected.map((value, index) => Math.abs((output[index] ?? 0) - value));
      const mean = errors.reduce((sum, value) => sum + value, 0) / errors.length;

      expect(image.width).toBe(40 / factor);
      expect(mean).toBeLessThanOrEqual(3);
      expect(Math.max(...errors)).toBeLessThanOrEqual(24);
    }
  });
});
