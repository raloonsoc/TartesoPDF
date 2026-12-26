import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import manifest from '../package.json';
import { parseArguments, UsageError } from '../src/cli/arguments.ts';
import { serializeEvent } from '../src/cli/protocol.ts';
import { buildClassicPdf, buildCompressedPdf } from './pdf-builder.ts';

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

const MAIN = resolve(import.meta.dir, '../src/cli/main.ts');
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const MOTOR_EVENT = { paso: 'motor', nombre: 'TartesoPDF', version: manifest.version };
const NOT_IMPLEMENTED = 'dibujar páginas todavía no está implementado';

type CliResult = {
  readonly events: readonly unknown[];
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;
};

let directory: string;

function threePages(): Map<number, string> {
  return new Map([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] >>'],
    [3, '<< /Type /Page >>'],
    [4, '<< /Type /Page >>'],
    [5, '<< /Type /Page /MediaBox [0 0 300 400] >>'],
  ]);
}

function parseEvents(stdout: string): readonly unknown[] {
  const events: unknown[] = [];
  for (const line of stdout.split('\n')) {
    if (line.length === 0) continue;
    const event: unknown = JSON.parse(line);
    events.push(event);
  }
  return events;
}

function runCli(file: string, pages: readonly number[]): CliResult {
  const result = Bun.spawnSync([
    process.execPath,
    MAIN,
    file,
    '992',
    join(directory, 'salida'),
    ...pages.map((page) => String(page)),
  ]);
  const stdout = result.stdout.toString();
  return {
    events: parseEvents(stdout),
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    stdout,
  };
}

function readSeconds(event: unknown): number {
  if (typeof event === 'object' && event !== null && 's' in event && typeof event.s === 'number') {
    return event.s;
  }
  throw new Error('El evento de apertura no tiene un tiempo válido');
}

function expectOpened(result: CliResult, pageCount: number): void {
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toBe('');
  expect(result.events[0]).toEqual(MOTOR_EVENT);
  const opened = result.events[1];
  expect(opened).toMatchObject({ paso: 'abrir', paginas: pageCount });
  const seconds = readSeconds(opened);
  expect(Number.isFinite(seconds)).toBe(true);
  expect(seconds).toBeGreaterThanOrEqual(0);
}

function expectNoPpmFiles(): void {
  expect(readdirSync(directory).filter((name) => name.endsWith('.ppm'))).toEqual([]);
}

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'tartesopdf-cli-'));
  writeFileSync(join(directory, 'clasico.pdf'), buildClassicPdf(threePages(), '/Root 1 0 R'));
  writeFileSync(join(directory, 'comprimido.pdf'), buildCompressedPdf(threePages(), '/Root 1 0 R'));
  writeFileSync(join(directory, 'roto.pdf'), 'esto no es un pdf');
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('CLI', () => {
  test('abre un PDF clásico de tres páginas y avisa de las páginas pedidas en orden', () => {
    const result = runCli(join(directory, 'clasico.pdf'), [2, 1]);
    expectOpened(result, 3);
    expect(result.events).toHaveLength(4);
    expect(result.events.slice(2)).toEqual([
      { paso: 'pagina', n: 2, error: NOT_IMPLEMENTED },
      { paso: 'pagina', n: 1, error: NOT_IMPLEMENTED },
    ]);
    expectNoPpmFiles();
  });

  test('abre un PDF comprimido de tres páginas y avisa de las páginas pedidas en orden', () => {
    const result = runCli(join(directory, 'comprimido.pdf'), [2, 1]);
    expectOpened(result, 3);
    expect(result.events).toHaveLength(4);
    expect(result.events.slice(2)).toEqual([
      { paso: 'pagina', n: 2, error: NOT_IMPLEMENTED },
      { paso: 'pagina', n: 1, error: NOT_IMPLEMENTED },
    ]);
    expectNoPpmFiles();
  });

  test('informa de una página fuera de rango', () => {
    const result = runCli(join(directory, 'clasico.pdf'), [9]);
    expectOpened(result, 3);
    expect(result.events).toHaveLength(3);
    expect(result.events[2]).toEqual({
      paso: 'pagina',
      n: 9,
      error: 'la página 9 no existe; el documento tiene 3',
    });
    expectNoPpmFiles();
  });

  test('informa de un fichero que no existe sin mostrar la ruta', () => {
    const missing = join(directory, 'no-existe.pdf');
    const result = runCli(missing, [1]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.events).toEqual([
      MOTOR_EVENT,
      { paso: 'abrir', error: 'no se puede leer el fichero (ENOENT)' },
    ]);
    expect(result.stdout).not.toContain(missing);
    expect(result.stdout).not.toContain('no-existe.pdf');
    expectNoPpmFiles();
  });

  test('informa de un fichero que no es PDF', () => {
    const result = runCli(join(directory, 'roto.pdf'), [1]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.events).toEqual([
      MOTOR_EVENT,
      { paso: 'abrir', error: 'Falta startxref al final del fichero' },
    ]);
    expectNoPpmFiles();
  });
});
