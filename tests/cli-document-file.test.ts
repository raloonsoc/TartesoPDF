import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readDocumentFile } from '../src/cli/document-file.ts';

const folder = mkdtempSync(join(tmpdir(), 'tartesopdf-file-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

function written(name: string, bytes: Uint8Array): string {
  const path = join(folder, name);
  writeFileSync(path, bytes);
  return path;
}

describe('lectura del fichero desde la línea de comandos', () => {
  test('un fichero pequeño se lee entero', () => {
    const bytes = Uint8Array.of(1, 2, 3);

    expect(readDocumentFile(written('small', bytes))).toEqual(Buffer.from(bytes));
  });

  test('un fichero grande se lee por los trozos que se piden', () => {
    const bytes = new Uint8Array(5 * 1024 * 1024);
    bytes.set([7, 8, 9], 4_500_000);
    const file = readDocumentFile(written('large', bytes));
    if (file instanceof Uint8Array) throw new Error('Se esperaba un fichero por trozos');
    const target = new Uint8Array(3);

    expect(file.length).toBe(bytes.length);
    expect(file.read(target, 4_500_000)).toBe(3);
    expect(target).toEqual(Uint8Array.of(7, 8, 9));
  });

  test('un fichero que no existe conserva el código del error del sistema', () => {
    expect(() => readDocumentFile(join(folder, 'missing'))).toThrow(
      expect.objectContaining({ code: 'ENOENT' }),
    );
  });

  test('un directorio conserva el código del error del sistema', () => {
    expect(() => readDocumentFile(folder)).toThrow(expect.objectContaining({ code: 'EISDIR' }));
  });
});
