import { describe, expect, test } from 'bun:test';
import { idctBlock, idctReducedBlock } from '../src/images/jpeg-idct.ts';

const TIE_TOLERANCE = 1e-6;
const BLOCKS = 4_000;

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function basis(points: number, output: number, frequency: number): number {
  const scale = frequency === 0 ? Math.SQRT1_2 : 1;
  return 0.5 * scale * Math.cos(((2 * output + 1) * frequency * Math.PI) / (2 * points));
}

function reference(
  coefficients: Int16Array,
  quantization: Uint16Array,
  pointsX: number,
  pointsY: number,
): number[] {
  const samples: number[] = [];
  for (let y = 0; y < pointsY; y++) {
    for (let x = 0; x < pointsX; x++) {
      let sum = 128;
      for (let v = 0; v < pointsY; v++) {
        for (let u = 0; u < pointsX; u++) {
          const value = (coefficients[v * pointsX + u] ?? 0) * (quantization[v * 8 + u] ?? 0);
          sum += basis(pointsX, x, u) * basis(pointsY, y, v) * value;
        }
      }
      samples.push(sum);
    }
  }
  return samples;
}

function divergences(actual: Uint8Array, exact: readonly number[]): string[] {
  const wrong: string[] = [];
  for (const [index, value] of exact.entries()) {
    const expected = Math.max(0, Math.min(255, Math.round(value)));
    const got = actual[index] ?? 0;
    if (got === expected) continue;
    const tie = Math.abs(value - Math.floor(value) - 0.5) < TIE_TOLERANCE;
    if (tie && Math.abs(got - expected) === 1) continue;
    wrong.push(`muestra ${index}: ${got} en lugar de ${value}`);
  }
  return wrong;
}

type Shape = {
  readonly name: string;
  readonly count: (next: () => number) => number;
  readonly span: number;
  readonly amplitude: number;
  readonly quantizer: number;
};

const SHAPES: readonly Shape[] = [
  { name: 'densos', count: () => 64, span: 64, amplitude: 60, quantizer: 30 },
  { name: 'extremos', count: () => 64, span: 64, amplitude: 65_535, quantizer: 65_535 },
  {
    name: 'dispersos',
    count: (next) => 1 + Math.floor(next() * 6),
    span: 64,
    amplitude: 200,
    quantizer: 20,
  },
  {
    name: 'de la esquina baja',
    count: (next) => 1 + Math.floor(next() * 8),
    span: 12,
    amplitude: 200,
    quantizer: 8,
  },
  {
    name: 'de la primera fila',
    count: (next) => 1 + Math.floor(next() * 4),
    span: 8,
    amplitude: 400,
    quantizer: 4,
  },
  {
    name: 'pequeños',
    count: (next) => 1 + Math.floor(next() * 10),
    span: 64,
    amplitude: 6,
    quantizer: 1,
  },
];

function fill(
  shape: Shape,
  next: () => number,
  coefficients: Int16Array,
  quantization: Uint16Array,
): void {
  coefficients.fill(0);
  for (let index = 0; index < quantization.length; index++) {
    quantization[index] = 1 + Math.floor(next() * shape.quantizer);
  }
  const count = shape.count(next);
  const span = Math.min(shape.span, coefficients.length);
  for (let placed = 0; placed < count; placed++) {
    const at = count >= span ? placed % span : Math.floor(next() * span);
    coefficients[at] = Math.round((next() - 0.5) * shape.amplitude);
  }
}

describe('transformada inversa de JPEG', () => {
  for (const shape of SHAPES) {
    test(`sigue la fórmula de la norma con coeficientes ${shape.name}`, () => {
      const next = random(shape.name.length * 7919);
      const coefficients = new Int16Array(64);
      const quantization = new Uint16Array(64);
      const actual = new Uint8Array(64);
      for (let block = 0; block < BLOCKS; block++) {
        fill(shape, next, coefficients, quantization);
        idctBlock(coefficients, 0, quantization, actual, 8, 0, 0);
        const wrong = divergences(actual, reference(coefficients, quantization, 8, 8));
        expect(wrong).toEqual([]);
      }
    });
  }

  test('sigue la fórmula con cada coeficiente aislado', () => {
    const quantization = new Uint16Array(64).fill(1);
    const actual = new Uint8Array(64);
    for (let at = 0; at < 64; at++) {
      for (const value of [-2_000, -255, -1, 1, 7, 255, 2_000]) {
        const coefficients = new Int16Array(64);
        coefficients[at] = value;
        idctBlock(coefficients, 0, quantization, actual, 8, 0, 0);
        expect(divergences(actual, reference(coefficients, quantization, 8, 8))).toEqual([]);
      }
    }
  });

  test('escribe solo su bloque dentro del destino', () => {
    const coefficients = new Int16Array(128);
    coefficients[64 + 9] = 50;
    const quantization = new Uint16Array(64).fill(4);
    const destination = new Uint8Array(24 * 24).fill(7);
    idctBlock(coefficients, 64, quantization, destination, 24, 8, 8);
    const block = new Uint8Array(64);
    idctBlock(coefficients, 64, quantization, block, 8, 0, 0);
    for (let y = 0; y < 24; y++) {
      for (let x = 0; x < 24; x++) {
        const inside = x >= 8 && x < 16 && y >= 8 && y < 16;
        const expected = inside ? (block[(y - 8) * 8 + x - 8] ?? 0) : 7;
        expect(destination[y * 24 + x]).toBe(expected);
      }
    }
  });
});

describe('transformada inversa reducida de JPEG', () => {
  const sizes = [1, 2, 4, 8];
  for (const pointsX of sizes) {
    for (const pointsY of sizes) {
      test(`sigue la fórmula con bloques de ${pointsX}×${pointsY}`, () => {
        const next = random(pointsX * 100 + pointsY);
        const coefficients = new Int16Array(pointsX * pointsY);
        const quantization = new Uint16Array(64);
        const actual = new Uint8Array(pointsX * pointsY);
        for (let block = 0; block < 600; block++) {
          const shape = SHAPES[block % SHAPES.length];
          if (shape === undefined) continue;
          fill(shape, next, coefficients, quantization);
          idctReducedBlock(coefficients, 0, quantization, pointsX, pointsY, actual, pointsX, 0, 0);
          const exact = reference(coefficients, quantization, pointsX, pointsY);
          expect(divergences(actual, exact)).toEqual([]);
        }
      });
    }
  }
});
