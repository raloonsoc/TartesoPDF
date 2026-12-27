import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const BRIDGE = resolve(import.meta.dir, 'arena/conformance.py');
const FUZZ_SEEDS = ['texto', 'imagen'];
const FUZZ_PER_SEED = 75;

const FAKE_ARENA: Readonly<Record<string, string>> = {
  'medir/arena.py': `
LADO = 1000
class _Generar:
    def lado_de(self, semilla):
        return 992
def _generar():
    return _Generar()
`,
  'medir/conformidad.py': `
import json, os
LIMITE = 30
PRUEBAS = {"liso": ("color", "", (1, 2, 3), None), "rejilla": ("JBIG2", "", None, None)}
def importar_pruebas(corpus):
    with open(os.path.join(corpus, "objetivos.json")) as f:
        return dict(PRUEBAS), json.load(f)["semilla"]
`,
  'medir/estabilidad.py': `
import os, sys
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOSTIL = os.path.join(RAIZ, "out", "hostil")
LIMITE = 45
def importar_casos():
    sys.path.insert(0, RAIZ)
    import hostil
    return hostil.CASOS
def semilla_corpus():
    return 7
`,
  'hostil.py': `
CASOS = {"bucle": ("estructura", "", None)}
SEMILLAS_FUZZ = {"texto": None, "imagen": None}
`,
  'out/conforme/objetivos.json': '{"semilla": 7, "objetivos": {"liso": [4, 5, 6]}}',
  'out/conforme/liso.pdf': '',
  'out/conforme/rejilla.pdf': '',
  'out/hostil/semilla.json': '{"semilla": 7}',
  'out/hostil/bucle.pdf': '',
};

const fuzzFiles = FUZZ_SEEDS.flatMap((seed, group) =>
  Array.from({ length: FUZZ_PER_SEED }, (_, index) => {
    const number = String(group * FUZZ_PER_SEED + index).padStart(4, '0');
    return `out/hostil/fuzz/fuzz_${seed}_${number}.pdf`;
  }),
);

const created: string[] = [];

afterEach(() => {
  for (const root of created.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fakeArena(changes: Readonly<Record<string, string | undefined>> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'arena-falsa-'));
  created.push(root);
  const files: Record<string, string | undefined> = {
    ...FAKE_ARENA,
    ...Object.fromEntries(fuzzFiles.map((file) => [file, ''])),
    ...changes,
  };
  for (const [path, content] of Object.entries(files)) {
    if (content === undefined) continue;
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function inventory(root: string, suite: 'conformidad' | 'estabilidad') {
  const python = Bun.which('python3') ?? 'python';
  const result = Bun.spawnSync([
    python,
    '-B',
    BRIDGE,
    root,
    'binario',
    suite,
    '1',
    '--solo-inventario',
  ]);
  return { exitCode: result.exitCode, stderr: result.stderr.toString() };
}

describe('inventario de los corpus antes de medir', () => {
  test('acepta los dos corpus completos', () => {
    const root = fakeArena();
    expect(inventory(root, 'conformidad')).toEqual({ exitCode: 0, stderr: '' });
    expect(inventory(root, 'estabilidad')).toEqual({ exitCode: 0, stderr: '' });
  });

  test('rechaza unos objetivos incompletos', () => {
    const root = fakeArena({ 'out/conforme/objetivos.json': '{"semilla": 7, "objetivos": {}}' });
    const result = inventory(root, 'conformidad');
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('faltan objetivos de: liso');
  });

  test('rechaza un corpus de conformidad sin alguno de sus PDF', () => {
    const result = inventory(fakeArena({ 'out/conforme/rejilla.pdf': undefined }), 'conformidad');
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain('rejilla.pdf');
  });

  test('rechaza un fuzz vacío o incompleto', () => {
    const empty = fakeArena(Object.fromEntries(fuzzFiles.map((file) => [file, undefined])));
    const short = fakeArena({ 'out/hostil/fuzz/fuzz_imagen_0149.pdf': undefined });
    for (const root of [empty, short]) {
      const result = inventory(root, 'estabilidad');
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('fuzz');
    }
  });
});
