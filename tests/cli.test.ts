import { describe, expect, test } from 'bun:test';
import { parseArguments, UsageError } from '../src/cli/arguments.ts';
import { serializeEvent } from '../src/cli/protocol.ts';

describe('parseArguments', () => {
  test('lee el fichero, el tamaño, el prefijo y todas las páginas', () => {
    expect(parseArguments(['a.pdf', '992', 'out/a', '1', '25'])).toEqual({
      file: 'a.pdf',
      longSidePixels: 992,
      outputPrefix: 'out/a',
      pages: [1, 25],
    });
  });

  test.each([
    [['a.pdf', '992', 'out/a']],
    [['a.pdf', '0', 'out/a', '1']],
    [['a.pdf', '1e3', 'out/a', '1']],
    [['a.pdf', '992', 'out/a', '-1']],
    [['a.pdf', '992', 'out/a', '99999999999999999999']],
  ])('rechaza %j', (args) => {
    expect(() => parseArguments(args)).toThrow(UsageError);
  });
});

test('escribe cada evento en una sola línea JSON aunque el mensaje tenga saltos', () => {
  const line = serializeEvent({ paso: 'pagina', n: 3, error: 'roto\n"xref"' });
  expect(line.indexOf('\n')).toBe(line.length - 1);
  expect(JSON.parse(line)).toEqual({ paso: 'pagina', n: 3, error: 'roto\n"xref"' });
});
