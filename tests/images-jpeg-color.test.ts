import { describe, expect, test } from 'bun:test';
import { chooseChromaLayout, type ChromaLayout, convertYcc } from '../src/images/jpeg-color.ts';

const BYTES = 256;
const EXHAUSTIVE_TIMEOUT_MS = 60_000;

function formula(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return Math.round(value);
}

function mismatches(layout: ChromaLayout, width: number): number {
  const luma = Uint8Array.from({ length: width }, (_, x) => x);
  const blueChroma = new Uint8Array(width);
  const redChroma = new Uint8Array(width);
  const output = new Uint8Array(width * 3);
  let wrong = 0;
  for (let blue = 0; blue < BYTES; blue++) {
    for (let red = 0; red < BYTES; red++) {
      blueChroma.fill(blue);
      redChroma.fill(red);
      convertYcc(output, 3, layout, luma, 0, blueChroma, 0, redChroma, 0);
      const cb = blue - 128;
      const cr = red - 128;
      for (let x = 0; x < width; x++) {
        const y = x & 255;
        if (output[x * 3] !== formula(y + 1.402 * cr)) wrong++;
        if (output[x * 3 + 1] !== formula(y - 0.344136 * cb - 0.714136 * cr)) wrong++;
        if (output[x * 3 + 2] !== formula(y + 1.772 * cb)) wrong++;
      }
    }
  }
  return wrong;
}

function identity(width: number): Uint32Array {
  return Uint32Array.from({ length: width }, (_, x) => x);
}

function halved(width: number): Uint32Array {
  return Uint32Array.from({ length: width }, (_, x) => x >> 1);
}

describe('conversión de YCbCr a RGB', () => {
  test('reconoce el croma completo, el reducido a la mitad y el resto', () => {
    const full = identity(9);
    const half = halved(9);
    const thirds = Uint32Array.from({ length: 9 }, (_, x) => Math.floor(x / 3));
    expect(chooseChromaLayout(full, full, full).kind).toBe('full');
    expect(chooseChromaLayout(full, half, half).kind).toBe('halved');
    expect(chooseChromaLayout(full, half, full).kind).toBe('mapped');
    expect(chooseChromaLayout(half, half, half).kind).toBe('mapped');
    expect(chooseChromaLayout(full, thirds, thirds).kind).toBe('mapped');
  });

  for (const [name, layout] of [
    ['completo', chooseChromaLayout(identity(BYTES), identity(BYTES), identity(BYTES))],
    ['a la mitad', chooseChromaLayout(identity(BYTES), halved(BYTES), halved(BYTES))],
    [
      'repartido por mapas',
      {
        kind: 'mapped',
        lumaMap: identity(BYTES),
        blueMap: identity(BYTES),
        redMap: identity(BYTES),
      },
    ],
  ] as const) {
    test(
      `da lo mismo que la fórmula en las 256³ combinaciones con el croma ${name}`,
      () => {
        expect(mismatches(layout, BYTES)).toBe(0);
      },
      EXHAUSTIVE_TIMEOUT_MS,
    );
  }

  test('convierte la última columna de una fila de anchura impar', () => {
    const layout = chooseChromaLayout(identity(5), halved(5), halved(5));
    const output = new Uint8Array(5 * 4).fill(9);
    const luma = Uint8Array.of(10, 20, 30, 40, 50);
    const blueChroma = Uint8Array.of(128, 128, 128);
    const redChroma = Uint8Array.of(128, 128, 228);
    convertYcc(output, 4, layout, luma, 0, blueChroma, 0, redChroma, 0);
    expect([...output]).toEqual([
      10, 10, 10, 9, 20, 20, 20, 9, 30, 30, 30, 9, 40, 40, 40, 9, 190, 0, 50, 9,
    ]);
  });
});
