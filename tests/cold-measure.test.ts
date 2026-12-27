import { describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { classifyDraw } from './cold/draw.ts';
import { withProfilingDirectory } from './cold/profiling-directory.ts';

const STDOUT = [
  '{"paso":"abrir","s":0.002,"paginas":1}',
  '{"paso":"pagina","n":1,"s":0.05,"pt":[1,1],"px":[1,1]}',
].join('\n');

function result(exitCode: number, stderr = '', stdout = STDOUT) {
  return { exitCode, stderr, stdout, wallSeconds: 0.1 };
}

describe('resultado de cada lanzamiento', () => {
  test('un dibujo entero da sus tiempos, aunque avise de problemas', () => {
    const warned = result(0, 'página 1: 1 problemas; el primero: algo\n');

    expect(classifyDraw(warned)).toEqual({
      kind: 'complete',
      run: { wall: 0.1, open: 0.002, page: 0.05 },
    });
  });

  test('un dibujo parcial no cuenta aunque el programa salga bien', () => {
    const partial = result(0, 'página 1: dibujada en parte; presupuesto agotado: tiempo\n');

    expect(classifyDraw(partial)).toEqual({ kind: 'partial' });
  });

  test('un código de error o la falta de tiempos es un fallo', () => {
    expect(classifyDraw(result(1))).toEqual({ kind: 'failed' });
    expect(classifyDraw(result(0, '', ''))).toEqual({ kind: 'failed' });
  });
});

describe('carpeta del binario de perfil', () => {
  test('está dentro de dist/ y se borra al acabar, también si falla', async () => {
    const root = mkdtempSync(join(tmpdir(), 'tartesopdf-frio-test-'));
    try {
      let used = '';
      await withProfilingDirectory(root, async (directory) => {
        used = directory;
        expect(dirname(directory)).toBe(join(root, 'dist'));
        expect(existsSync(directory)).toBe(true);
      });
      expect(existsSync(used)).toBe(false);

      const failing = withProfilingDirectory(root, async (directory) => {
        used = directory;
        throw new Error('fallo provocado');
      });
      await expect(failing).rejects.toThrow('fallo provocado');
      expect(existsSync(used)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
