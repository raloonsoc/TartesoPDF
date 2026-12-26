import { describe, expect, test } from 'bun:test';
import { glyphForCode, type SimpleEncoding } from '../src/fonts/simple-truetype.ts';
import { parseTrueType, type TrueTypeFont } from '../src/fonts/truetype.ts';
import { buildTrueTypeFont, type TestCmap, type TestPost } from './truetype-builder.ts';

type FontSpec = {
  readonly glyphCount?: number;
  readonly cmaps?: readonly TestCmap[];
  readonly advances?: readonly number[];
  readonly post?: TestPost;
};

function buildFont(spec: FontSpec = {}): TrueTypeFont {
  const glyphCount = spec.glyphCount ?? 32;
  const glyphs = Array.from({ length: glyphCount }, () => ({ kind: 'empty' as const }));
  const extra: {
    cmaps?: readonly TestCmap[];
    advances?: readonly number[];
    post?: TestPost;
  } = {};
  if (spec.cmaps !== undefined) extra.cmaps = spec.cmaps;
  if (spec.advances !== undefined) extra.advances = spec.advances;
  if (spec.post !== undefined) extra.post = spec.post;
  return parseTrueType(buildTrueTypeFont({ glyphs, ...extra }));
}

function namesWith(
  entries: readonly (readonly [number, string])[],
): readonly (string | undefined)[] {
  const names: (string | undefined)[] = [];
  for (let code = 0; code < 256; code++) names.push(undefined);
  for (const [code, name] of entries) names[code] = name;
  return names;
}

function nonSymbolic(entries: readonly (readonly [number, string])[]): SimpleEncoding {
  return { symbolic: false, names: namesWith(entries) };
}

const SYMBOLIC: SimpleEncoding = { symbolic: true, names: undefined };
const NO_NAMES: SimpleEncoding = { symbolic: false, names: undefined };

describe('glyphForCode no simbólica con nombres', () => {
  test('usa el cmap (3,1) mediante el Unicode del nombre', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        {
          platform: 3,
          encoding: 1,
          format: 4,
          mappings: [
            [0x41, 5],
            [0xfb01, 7],
          ],
        },
      ],
    });
    const encoding = nonSymbolic([
      [0x41, 'A'],
      [0x42, 'fi'],
      [0x43, 'uni0041'],
    ]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(5);
    expect(glyphForCode(font, encoding, 0x42)).toBe(7);
    expect(glyphForCode(font, encoding, 0x43)).toBe(5);
  });

  test('acepta sufijos y componentes en el nombre', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 5]] }],
    });
    const encoding = nonSymbolic([
      [0x41, 'uni0041.alt'],
      [0x42, 'u0041'],
    ]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(5);
    expect(glyphForCode(font, encoding, 0x42)).toBe(5);
  });

  test('si (3,1) falla prueba (1,0) con el código MacRoman del nombre', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        { platform: 3, encoding: 1, format: 0, mappings: [[0x41, 5]] },
        { platform: 1, encoding: 0, format: 0, mappings: [[0xd2, 9]] },
      ],
    });
    const encoding = nonSymbolic([[0x41, 'quotedblleft']]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(9);
  });

  test('si los cmap fallan busca el nombre en la tabla post', () => {
    const names: string[] = [];
    for (let index = 0; index < 12; index++) names.push(index === 8 ? 'myGlyph' : '.notdef');
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 5]] }],
      post: { version: 2, names },
    });
    const encoding = nonSymbolic([[0x41, 'myGlyph']]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(8);
  });

  test('no interpreta nombres numéricos gNN, glyphNN ni cidNN', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 5]] }],
      post: { version: 2, names: ['.notdef'] },
    });
    const encoding = nonSymbolic([
      [0x41, 'g5'],
      [0x42, 'glyph5'],
      [0x43, 'cid5'],
    ]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(0);
    expect(glyphForCode(font, encoding, 0x42)).toBe(0);
    expect(glyphForCode(font, encoding, 0x43)).toBe(0);
  });

  test('los códigos sin nombre usan StandardEncoding', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        {
          platform: 3,
          encoding: 1,
          format: 4,
          mappings: [
            [0x41, 5],
            [0x2019, 8],
            [0x2018, 9],
          ],
        },
      ],
    });
    const encoding = nonSymbolic([[0x42, 'fi']]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(5);
    expect(glyphForCode(font, encoding, 0x27)).toBe(8);
    expect(glyphForCode(font, encoding, 0x60)).toBe(9);
  });

  test('no usa un cmap (3,1) para un nombre de varios code points', () => {
    const cmaps: readonly TestCmap[] = [
      { platform: 3, encoding: 1, format: 0, mappings: [[0x66, 5]] },
    ];
    const withoutPost = buildFont({ glyphCount: 16, cmaps });
    expect(glyphForCode(withoutPost, nonSymbolic([[0x41, 'f_i']]), 0x41)).toBe(0);
    const postNames: string[] = [];
    for (let index = 0; index < 11; index++) postNames.push(index === 10 ? 'f_i' : '.notdef');
    const withPost = buildFont({
      glyphCount: 16,
      cmaps,
      post: { version: 2, names: postNames },
    });
    expect(glyphForCode(withPost, nonSymbolic([[0x41, 'f_i']]), 0x41)).toBe(10);
  });

  test('si la vía de nombres da cero prueba la simbólica (3,0)', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 0, format: 0, mappings: [[0x41, 12]] }],
    });
    expect(glyphForCode(font, nonSymbolic([[0x41, 'foo']]), 0x41)).toBe(12);
  });

  test('la vía de nombres tiene prioridad sobre la simbólica', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        { platform: 3, encoding: 1, format: 0, mappings: [[0x41, 13]] },
        { platform: 3, encoding: 0, format: 0, mappings: [[0x41, 12]] },
      ],
    });
    expect(glyphForCode(font, nonSymbolic([[0x41, 'A']]), 0x41)).toBe(13);
  });
});

describe('glyphForCode simbólica o sin nombres', () => {
  test('usa el cmap (3,0) con el código directamente', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 0, format: 0, mappings: [[0x41, 3]] }],
    });
    expect(glyphForCode(font, SYMBOLIC, 0x41)).toBe(3);
  });

  test.each([
    [0xf041, 5],
    [0xf141, 6],
    [0xf241, 7],
  ])('prueba el código simbólico %#', (mappedCode, expected) => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 0, format: 4, mappings: [[mappedCode, expected]] }],
    });
    expect(glyphForCode(font, SYMBOLIC, 0x41)).toBe(expected);
  });

  test('respeta el orden código, 0xF000, 0xF100 y 0xF200', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        {
          platform: 3,
          encoding: 0,
          format: 4,
          mappings: [
            [0x41, 3],
            [0xf041, 5],
            [0xf141, 6],
          ],
        },
      ],
    });
    expect(glyphForCode(font, SYMBOLIC, 0x41)).toBe(3);
    const fallback = buildFont({
      glyphCount: 16,
      cmaps: [
        {
          platform: 3,
          encoding: 0,
          format: 4,
          mappings: [
            [0xf041, 5],
            [0xf141, 6],
          ],
        },
      ],
    });
    expect(glyphForCode(fallback, SYMBOLIC, 0x41)).toBe(5);
  });

  test('si (3,0) no da glifo usa (1,0) con el código', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 1, encoding: 0, format: 0, mappings: [[0x41, 9]] }],
    });
    expect(glyphForCode(font, SYMBOLIC, 0x41)).toBe(9);
  });

  test('sin nombres y sin símbolo, la vía secundaria usa StandardEncoding', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 8]] }],
    });
    expect(glyphForCode(font, NO_NAMES, 0x41)).toBe(8);
  });

  test('una fuente simbólica con nombres prueba los nombres si (3,0) da cero', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        { platform: 3, encoding: 0, format: 0, mappings: [[0x42, 3]] },
        { platform: 3, encoding: 1, format: 0, mappings: [[0x41, 9]] },
      ],
    });
    const encoding: SimpleEncoding = { symbolic: true, names: namesWith([[0x41, 'A']]) };
    expect(glyphForCode(font, encoding, 0x41)).toBe(9);
  });

  test('una fuente simbólica con nombres prefiere (3,0) a los nombres', () => {
    const font = buildFont({
      glyphCount: 16,
      cmaps: [
        { platform: 3, encoding: 0, format: 4, mappings: [[0xf041, 11]] },
        { platform: 3, encoding: 1, format: 0, mappings: [[0x41, 9]] },
      ],
    });
    const encoding: SimpleEncoding = { symbolic: true, names: namesWith([[0x41, 'A']]) };
    expect(glyphForCode(font, encoding, 0x41)).toBe(11);
  });
});

describe('glyphForCode sin cmap utilizable', () => {
  test('busca el nombre en la tabla post', () => {
    const font = buildFont({
      glyphCount: 10,
      post: { version: 2, names: ['.notdef', 'A', 'B'] },
    });
    const encoding = nonSymbolic([
      [0x41, 'A'],
      [0x42, 'B'],
    ]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(1);
    expect(glyphForCode(font, encoding, 0x42)).toBe(2);
  });

  test('sin nombres en el post usa el código como glifo si cabe', () => {
    const font = buildFont({ glyphCount: 100 });
    const encoding = nonSymbolic([[0x41, 'g1']]);
    expect(glyphForCode(font, encoding, 0x41)).toBe(0x41);
    expect(glyphForCode(font, encoding, 0x50)).toBe(0x50);
    expect(glyphForCode(font, encoding, 0x99)).toBe(0);
    const small = buildFont({ glyphCount: 50 });
    expect(glyphForCode(small, encoding, 0x41)).toBe(0);
  });

  test('sin nombres declarados también busca en post con StandardEncoding', () => {
    const postNames: string[] = ['.notdef', 'A'];
    const font = buildFont({ glyphCount: 10, post: { version: 2, names: postNames } });
    expect(glyphForCode(font, NO_NAMES, 0x41)).toBe(1);
  });

  test('una fuente simbólica sin nombres no usa StandardEncoding en post', () => {
    const glyphs = Array.from({ length: 50 }, () => ({ kind: 'empty' as const }));
    const font = parseTrueType(buildTrueTypeFont({ glyphs, post: { version: 1 } }));
    expect(glyphForCode(font, SYMBOLIC, 0x20)).toBe(0x20);
    expect(glyphForCode(font, SYMBOLIC, 0x41)).toBe(0);
  });

  test('con un cmap (3,1) presente pero sin coincidencia no usa el código como glifo', () => {
    const font = buildFont({
      glyphCount: 100,
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x42, 2]] }],
    });
    expect(glyphForCode(font, nonSymbolic([[0x41, 'g1']]), 0x41)).toBe(0);
  });
});

describe('glyphForCode valida el código', () => {
  test('rechaza códigos fuera de 0..255 o no enteros', () => {
    const font = buildFont({
      glyphCount: 32,
      cmaps: [{ platform: 3, encoding: 1, format: 0, mappings: [[0x41, 5]] }],
    });
    for (const code of [-1, 256, 1000, 1.5, Number.NaN]) {
      expect(glyphForCode(font, nonSymbolic([[0x41, 'A']]), code)).toBe(0);
      expect(glyphForCode(font, SYMBOLIC, code)).toBe(0);
    }
  });
});

describe('glyphForCode con otros cmaps de Unicode', () => {
  test.each([
    [0, 3],
    [0, 4],
    [3, 10],
  ])('una fuente no simbólica busca el nombre en el cmap (%i,%i)', (platform, encoding) => {
    const font = buildFont({ cmaps: [{ platform, encoding, format: 4, mappings: [[0x20ac, 9]] }] });
    expect(glyphForCode(font, nonSymbolic([[0x80, 'Euro']]), 0x80)).toBe(9);
  });

  test('una fuente simbólica con solo un cmap (3,1) lo consulta con el código', () => {
    const font = buildFont({
      cmaps: [{ platform: 3, encoding: 1, format: 4, mappings: [[0x41, 7]] }],
    });
    expect(glyphForCode(font, SYMBOLIC, 0x41)).toBe(7);
  });
});
