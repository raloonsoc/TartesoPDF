import { describe, expect, test } from 'bun:test';
import { readSessionToken } from '../viewer/client/api.ts';
import type { boot } from '../viewer/client/main.ts';

type BootFunction = typeof boot;
const bootReference: BootFunction | undefined = undefined;
void bootReference;

describe('sesión del cliente del visor', () => {
  test('lee el token del fragmento y lo ignora si falta', () => {
    expect(readSessionToken('#token=abc-123')).toBe('abc-123');
    expect(readSessionToken('#otra=1&token=xyz')).toBe('xyz');
    expect(readSessionToken('')).toBeUndefined();
    expect(readSessionToken('#token=')).toBeUndefined();
    expect(readSessionToken('#otra=1')).toBeUndefined();
  });
});
