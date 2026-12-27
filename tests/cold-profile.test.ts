import { describe, expect, test } from 'bun:test';
import {
  ColdProfileError,
  groupProfiles,
  isUsableProfile,
  parseCpuProfile,
} from './cold/profile.ts';

type Frame = readonly [id: number, url: string, children?: readonly number[], name?: string];

function profile(frames: readonly Frame[], samples: readonly (readonly [number, number])[]) {
  return parseCpuProfile(
    JSON.stringify({
      nodes: frames.map(([id, url, children = [], name = 'f']) => ({
        id,
        callFrame: { functionName: name, url },
        children,
      })),
      samples: samples.map(([id]) => id),
      timeDeltas: samples.map(([, micros]) => micros),
    }),
  );
}

const TREE: readonly Frame[] = [
  [1, '', [2, 8, 9]],
  [2, 'src/cli/main.ts', [3, 6]],
  [3, 'src/render/render-page.ts', [4, 5]],
  [4, 'src/content/interpreter.ts', [10]],
  [5, 'src/raster/coverage.ts', [7]],
  [6, 'src/render/open-document.ts', [11]],
  [7, ''],
  [8, 'node:fs'],
  [9, '', [], '(garbage collector)'],
  [10, 'src/content/calculator-program.ts'],
  [11, 'src/cos/document.ts'],
];

describe('reparto del perfil', () => {
  test('cada muestra va al módulo de src/ más cercano y a su fase', () => {
    const totals = groupProfiles([
      profile(TREE, [
        [4, 10],
        [5, 20],
        [7, 5],
        [10, 7],
        [11, 3],
        [8, 2],
        [2, 4],
      ]),
    ]);

    expect(Object.fromEntries(totals.page)).toEqual({ content: 10, raster: 25, postscript: 7 });
    expect(Object.fromEntries(totals.open)).toEqual({ cos: 3 });
    expect(Object.fromEntries(totals.outside)).toEqual({ engine: 2, cli: 4 });
  });

  test('el recolector de basura se cuenta aparte y varios perfiles se suman', () => {
    const one = profile(TREE, [
      [9, 6],
      [4, 1],
    ]);

    const totals = groupProfiles([one, one]);

    expect(totals.outside.get('gc')).toBe(12);
    expect(totals.page.get('content')).toBe(2);
  });

  test('rechaza un perfil incompleto o que apunta a nodos que no existen', () => {
    expect(() => parseCpuProfile('{"nodes":[]}')).toThrow(ColdProfileError);
    expect(() => parseCpuProfile('no es JSON')).toThrow(ColdProfileError);
    expect(() => groupProfiles([profile(TREE, [[99, 1]])])).toThrow(ColdProfileError);
  });

  test('un ciclo entre nodos no bloquea el reparto', () => {
    const cyclic = profile(
      [
        [1, 'src/content/a.ts', [2]],
        [2, 'src/content/b.ts', [1]],
      ],
      [[2, 5]],
    );

    expect(groupProfiles([cyclic]).outside.get('content')).toBe(5);
  });

  test('reconoce las rutas de los mapas de origen sean relativas, absolutas o file://', () => {
    for (const prefix of ['', './', '../../', '/home/x/src/repo/', 'file:///home/x/repo/']) {
      const totals = groupProfiles([
        profile(
          [
            [1, `${prefix}src/render/render-page.ts`, [2]],
            [2, `${prefix}src/content/calculator-program.ts`],
          ],
          [[2, 4]],
        ),
      ]);

      expect(Object.fromEntries(totals.page)).toEqual({ postscript: 4 });
    }
  });

  test('un perfil sin mapas de origen o sin muestras de página no sirve', () => {
    const unmapped = profile([[1, 'file:///$bunfs/root/tartesopdf']], [[1, 9]]);

    expect(isUsableProfile(unmapped)).toBe(false);
    expect(isUsableProfile(profile(TREE, []))).toBe(false);
    expect(isUsableProfile(profile(TREE, [[4, 1]]))).toBe(true);
  });

  test('suma el tiempo propio de cada función de raster en la fase de página', () => {
    const tree: readonly Frame[] = [
      [1, 'src/render/render-page.ts', [2, 4]],
      [2, 'src/raster/kernel-sweep.ts', [3], 'processBand'],
      [3, '', [], 'fill'],
      [4, 'src/raster/composite.ts', [], 'compositePixel'],
    ];
    const one = profile(tree, [
      [2, 3],
      [3, 2],
      [4, 1],
    ]);

    expect(groupProfiles([one, one]).rasterFunctions).toEqual([
      { file: 'src/raster/kernel-sweep.ts', name: 'processBand', micros: 10 },
      { file: 'src/raster/composite.ts', name: 'compositePixel', micros: 2 },
    ]);
  });
});
