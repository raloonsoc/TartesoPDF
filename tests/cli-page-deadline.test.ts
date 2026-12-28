import { describe, expect, test } from 'bun:test';
import { pageDeadlines } from '../src/cli/page-deadline.ts';

describe('plazos que pide el comando para cada página', () => {
  test('la primera página tiene 38 s, y 84 s si se le van en funciones', () => {
    expect(pageDeadlines(100)).toEqual({
      maxMilliseconds: 38_000,
      maxFunctionMilliseconds: 84_000,
    });
  });

  test('una página posterior no pasa de lo que le queda al proceso', () => {
    expect(pageDeadlines(60_000)).toEqual({
      maxMilliseconds: 26_000,
      maxFunctionMilliseconds: 26_000,
    });
  });

  test('con el proceso agotado, aún deja dibujar una página corriente', () => {
    expect(pageDeadlines(120_000)).toEqual({
      maxMilliseconds: 1000,
      maxFunctionMilliseconds: 1000,
    });
  });

  test('ninguna página que empiece a tiempo termina después del presupuesto', () => {
    for (const elapsed of [0, 5000, 30_000, 48_000, 80_000, 85_000]) {
      const { maxMilliseconds, maxFunctionMilliseconds } = pageDeadlines(elapsed);
      expect(elapsed + Math.max(maxMilliseconds, maxFunctionMilliseconds)).toBeLessThanOrEqual(
        86_000,
      );
    }
  });
});
