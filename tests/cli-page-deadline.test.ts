import { describe, expect, test } from 'bun:test';
import { pageDeadline } from '../src/cli/page-deadline.ts';

describe('plazo que pide el comando para cada página', () => {
  test('la primera página tiene 84 s', () => {
    expect(pageDeadline(100)).toEqual({ maxMilliseconds: 84_000 });
  });

  test('una página posterior no pasa de lo que le queda al proceso', () => {
    expect(pageDeadline(60_000)).toEqual({ maxMilliseconds: 26_000 });
  });

  test('con el proceso agotado, aún deja dibujar una página corriente', () => {
    expect(pageDeadline(120_000)).toEqual({ maxMilliseconds: 1000 });
  });

  test('ninguna página que empiece a tiempo termina después del presupuesto', () => {
    for (const elapsed of [0, 5000, 30_000, 48_000, 80_000, 85_000]) {
      expect(elapsed + pageDeadline(elapsed).maxMilliseconds).toBeLessThanOrEqual(86_000);
    }
  });
});
