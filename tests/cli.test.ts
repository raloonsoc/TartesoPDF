import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import manifest from '../package.json';
import { parseArguments, UsageError } from '../src/cli/arguments.ts';
import { encodePpm } from '../src/cli/ppm.ts';
import { serializeEvent } from '../src/cli/protocol.ts';
import { buildClassicPdf, buildCompressedPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();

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

test('codifica RGBA como un PPM P6 RGB', () => {
  const ppm = encodePpm({
    width: 2,
    height: 1,
    pixels: new Uint8ClampedArray([10, 20, 30, 255, 40, 50, 60, 255]),
  });
  expect(new TextDecoder().decode(ppm.subarray(0, 11))).toBe('P6\n2 1\n255\n');
  expect(ppm.length).toBe(17);
  expect([...ppm.subarray(11)]).toEqual([10, 20, 30, 40, 50, 60]);
});

const MAIN = resolve(import.meta.dir, '../src/cli/main.ts');
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const MOTOR_EVENT = { paso: 'motor', nombre: 'TartesoPDF', version: manifest.version };

type CliResult = {
  readonly events: readonly unknown[];
  readonly exitCode: number | null;
  readonly stderr: string;
  readonly stdout: string;
};

type CliOptions = {
  readonly side?: number;
  readonly prefix?: string;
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

function twoColoredPages(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R 5 0 R] >>'],
      [3, '<< /Type /Page /MediaBox [0 0 100 100] /Contents 4 0 R >>'],
      [4, { dictionary: '', data: encoder.encode('1 0 0 rg 0 0 100 100 re f') }],
      [5, '<< /Type /Page /MediaBox [0 0 100 100] /Contents 6 0 R >>'],
      [6, { dictionary: '', data: encoder.encode('0 0 1 rg 0 0 100 100 re f') }],
    ]),
    '/Root 1 0 R',
  );
}

function pagesWithProblems(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R] >>'],
      [3, '<< /Type /Page /MediaBox [0 0 100 100] /Contents 4 0 R >>'],
      [
        4,
        {
          dictionary: '',
          data: encoder.encode('1 0 0 rg 0 0 50 100 re f operadorRaro 0 1 0 rg 50 0 50 100 re f'),
        },
      ],
    ]),
    '/Root 1 0 R',
  );
}

function pagesWithBrokenPage(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, CATALOG],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] >>'],
      [3, '42'],
      [4, '<< /Type /Page /MediaBox [0 0 100 100] /Contents 5 0 R >>'],
      [5, { dictionary: '', data: encoder.encode('1 0 0 rg 0 0 100 100 re f') }],
    ]),
    '/Root 1 0 R',
  );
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

function runCli(file: string, pages: readonly number[], options: CliOptions = {}): CliResult {
  const result = Bun.spawnSync([
    process.execPath,
    MAIN,
    file,
    String(options.side ?? 992),
    options.prefix ?? join(directory, 'salida'),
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
  throw new Error('El evento no tiene un tiempo válido');
}

function expectOpened(result: CliResult, pageCount: number): void {
  expect(result.events[0]).toEqual(MOTOR_EVENT);
  const opened = result.events[1];
  expect(opened).toMatchObject({ paso: 'abrir', paginas: pageCount });
  const seconds = readSeconds(opened);
  expect(Number.isFinite(seconds)).toBe(true);
  expect(seconds).toBeGreaterThanOrEqual(0);
}

function ppmFiles(): readonly string[] {
  return readdirSync(directory)
    .filter((name) => name.endsWith('.ppm'))
    .sort();
}

function readPpm(name: string): {
  readonly bytes: Buffer;
  readonly header: string;
  readonly width: number;
  readonly height: number;
} {
  const bytes = readFileSync(join(directory, name));
  const first = bytes.indexOf(0x0a);
  const second = bytes.indexOf(0x0a, first + 1);
  const third = bytes.indexOf(0x0a, second + 1);
  const header = bytes.subarray(0, third + 1).toString('ascii');
  const lines = header.trimEnd().split('\n');
  const [width, height] = (lines[1] ?? '').split(' ').map(Number);
  return { bytes, header, width: width ?? 0, height: height ?? 0 };
}

function ppmPixel(
  ppm: { readonly bytes: Buffer; readonly header: string; readonly width: number },
  x: number,
  y: number,
): readonly [number, number, number] {
  const offset = Buffer.byteLength(ppm.header) + (y * ppm.width + x) * 3;
  return [ppm.bytes[offset] ?? -1, ppm.bytes[offset + 1] ?? -1, ppm.bytes[offset + 2] ?? -1];
}

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'tartesopdf-cli-'));
  writeFileSync(join(directory, 'clasico.pdf'), buildClassicPdf(threePages(), '/Root 1 0 R'));
  writeFileSync(join(directory, 'comprimido.pdf'), buildCompressedPdf(threePages(), '/Root 1 0 R'));
  writeFileSync(join(directory, 'roto.pdf'), 'esto no es un pdf');
  writeFileSync(join(directory, 'colores.pdf'), twoColoredPages());
  writeFileSync(join(directory, 'problemas.pdf'), pagesWithProblems());
  writeFileSync(join(directory, 'pagina-rota.pdf'), pagesWithBrokenPage());
});

beforeEach(() => {
  for (const name of ppmFiles()) rmSync(join(directory, name), { force: true });
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('CLI', () => {
  test('abre un PDF clásico y dibuja las páginas pedidas en orden', () => {
    const result = runCli(join(directory, 'clasico.pdf'), [2, 1]);
    expectOpened(result, 3);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.events).toHaveLength(4);
    expect(result.events.slice(2)).toMatchObject([
      { paso: 'pagina', n: 2, pt: [612, 792], px: [767, 992] },
      { paso: 'pagina', n: 1, pt: [612, 792], px: [767, 992] },
    ]);
    expect(Number.isFinite(readSeconds(result.events[2]))).toBe(true);
    expect(ppmFiles()).toEqual(['salida_p1.ppm', 'salida_p2.ppm']);
  });

  test('abre un PDF comprimido y dibuja las páginas pedidas en orden', () => {
    const result = runCli(join(directory, 'comprimido.pdf'), [2, 1]);
    expectOpened(result, 3);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.events).toHaveLength(4);
    expect(result.events.slice(2)).toMatchObject([
      { paso: 'pagina', n: 2, pt: [612, 792], px: [767, 992] },
      { paso: 'pagina', n: 1, pt: [612, 792], px: [767, 992] },
    ]);
    expect(ppmFiles()).toEqual(['salida_p1.ppm', 'salida_p2.ppm']);
  });

  test('informa de una página fuera de rango', () => {
    const result = runCli(join(directory, 'clasico.pdf'), [9]);
    expectOpened(result, 3);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.events).toHaveLength(3);
    expect(result.events[2]).toEqual({
      paso: 'pagina',
      n: 9,
      error: 'la página 9 no existe; el documento tiene 3',
    });
    expect(ppmFiles()).toEqual([]);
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
    expect(ppmFiles()).toEqual([]);
  });

  test('informa de un fichero que no es PDF', () => {
    const result = runCli(join(directory, 'roto.pdf'), [1]);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.events).toEqual([
      MOTOR_EVENT,
      { paso: 'abrir', error: 'Falta startxref al final del fichero' },
    ]);
    expect(ppmFiles()).toEqual([]);
  });

  test('escribe un PPM P6 con cabecera, longitud y píxel esperados', () => {
    const result = runCli(join(directory, 'colores.pdf'), [1], { side: 100 });

    expectOpened(result, 2);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.events[2]).toMatchObject({
      paso: 'pagina',
      n: 1,
      pt: [100, 100],
      px: [100, 100],
    });
    expect(Number.isFinite(readSeconds(result.events[2]))).toBe(true);

    const ppm = readPpm('salida_p1.ppm');
    expect(ppm.header).toBe('P6\n100 100\n255\n');
    expect(ppm.bytes.length).toBe(Buffer.byteLength(ppm.header) + 100 * 100 * 3);
    expect(ppmPixel(ppm, 50, 50)).toEqual([255, 0, 0]);
  });

  test('varias páginas escriben varios PPM en orden', () => {
    const result = runCli(join(directory, 'colores.pdf'), [2, 1], { side: 100 });

    expect(result.exitCode).toBe(0);
    expect(result.events.slice(2)).toMatchObject([
      { paso: 'pagina', n: 2, pt: [100, 100], px: [100, 100] },
      { paso: 'pagina', n: 1, pt: [100, 100], px: [100, 100] },
    ]);
    expect(ppmFiles()).toEqual(['salida_p1.ppm', 'salida_p2.ppm']);
    expect(ppmPixel(readPpm('salida_p2.ppm'), 50, 50)).toEqual([0, 0, 255]);
    expect(ppmPixel(readPpm('salida_p1.ppm'), 50, 50)).toEqual([255, 0, 0]);
  });

  test('una página fuera de rango junto a una válida dibuja la válida y sale con 1', () => {
    const result = runCli(join(directory, 'colores.pdf'), [9, 1], { side: 100 });

    expect(result.exitCode).toBe(1);
    expect(result.events.slice(2)).toMatchObject([
      { paso: 'pagina', n: 9, error: 'la página 9 no existe; el documento tiene 2' },
      { paso: 'pagina', n: 1, pt: [100, 100], px: [100, 100] },
    ]);
    expect(ppmFiles()).toEqual(['salida_p1.ppm']);
    expect(ppmPixel(readPpm('salida_p1.ppm'), 50, 50)).toEqual([255, 0, 0]);
  });

  test('un directorio de salida inexistente da un error de página sin ruta', () => {
    const prefix = join(directory, 'no-existe', 'salida');
    const result = runCli(join(directory, 'colores.pdf'), [1], { side: 100, prefix });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.events[2]).toEqual({
      paso: 'pagina',
      n: 1,
      error: 'no se puede escribir el PPM (ENOENT)',
    });
    expect(result.stdout).not.toContain(prefix);
    expect(result.stdout).not.toContain('no-existe');
    expect(ppmFiles()).toEqual([]);
  });

  test('resume los problemas del contenido en stderr y nunca en stdout', () => {
    const result = runCli(join(directory, 'problemas.pdf'), [1], { side: 100 });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe(
      'página 1: 1 problemas; el primero: Operador desconocido: operadorRaro\n',
    );
    expect(result.stdout).not.toContain('problemas');
    expect(result.stdout).not.toContain('operadorRaro');
    const ppm = readPpm('salida_p1.ppm');
    expect(ppmPixel(ppm, 25, 50)).toEqual([255, 0, 0]);
    expect(ppmPixel(ppm, 75, 50)).toEqual([0, 255, 0]);
  });

  test('una página rota da un evento de error y sigue con las demás', () => {
    const result = runCli(join(directory, 'pagina-rota.pdf'), [1, 2], { side: 100 });

    expectOpened(result, 2);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('');
    expect(result.events.slice(2)).toMatchObject([
      { paso: 'pagina', n: 1, error: 'Se esperaba un nodo del árbol de páginas' },
      { paso: 'pagina', n: 2, pt: [100, 100], px: [100, 100] },
    ]);
    expect(ppmFiles()).toEqual(['salida_p2.ppm']);
    expect(ppmPixel(readPpm('salida_p2.ppm'), 50, 50)).toEqual([255, 0, 0]);
  });
});
