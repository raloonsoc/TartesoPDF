import { describe, expect, test } from 'bun:test';
import { isCjkText, regionFromName, regionFromTexts } from '../src/fonts/cjk-region.ts';
import { emboldeningFor } from '../src/fonts/cjk-weight.ts';
import { emboldenOutline } from '../src/fonts/embolden.ts';
import { PathVerb } from '../src/fonts/outline.ts';
import { resolvePictographs } from '../src/fonts/pictographs.ts';
import { parseToUnicodeMap } from '../src/fonts/to-unicode-map.ts';

function square(size: number, clockwise: boolean) {
  const corners = [0, 0, size, 0, size, size, 0, size];
  const reversed = [0, 0, 0, size, size, size, size, 0];
  const { move, line, close } = PathVerb;
  return {
    verbs: new Uint8Array([move, line, line, line, close]),
    points: new Float64Array(clockwise ? reversed : corners),
  };
}

describe('Engrosado de contornos', () => {
  for (const clockwise of [false, true]) {
    test(`desplaza cada borde medio grosor hacia fuera (horario: ${clockwise})`, () => {
      const points = [...emboldenOutline(square(10, clockwise), 2).points];
      expect(Math.min(...points)).toBeCloseTo(-1, 9);
      expect(Math.max(...points)).toBeCloseTo(11, 9);
    });
  }

  test('un grosor negativo adelgaza y cero no cambia nada', () => {
    const points = [...emboldenOutline(square(10, false), -2).points];
    expect(Math.min(...points)).toBeCloseTo(1, 9);
    expect(Math.max(...points)).toBeCloseTo(9, 9);
    const outline = square(10, false);
    expect(emboldenOutline(outline, 0)).toBe(outline);
  });

  test('un glifo denso engorda menos, en proporción a lo que pasa del tope', () => {
    const points = [...emboldenOutline(square(10, false), 2, 20).points];
    expect(Math.min(...points)).toBeCloseTo(-0.5, 9);
    expect(Math.max(...points)).toBeCloseTo(10.5, 9);
    const thinned = [...emboldenOutline(square(10, false), -2, 20).points];
    expect(Math.min(...thinned)).toBeCloseTo(1, 9);
  });

  test('el agujero de una letra se estrecha al engrosar', () => {
    const outer = square(10, false);
    const hole = square(4, true);
    const outline = {
      verbs: new Uint8Array([...outer.verbs, ...hole.verbs]),
      points: new Float64Array([...outer.points, ...hole.points.map((value) => value + 3)]),
    };
    const points = [...emboldenOutline(outline, 1).points.slice(8)];
    expect(Math.min(...points)).toBeCloseTo(3.5, 9);
    expect(Math.max(...points)).toBeCloseTo(6.5, 9);
  });
});

describe('Contornos degenerados', () => {
  test('un contorno sin área queda intacto', () => {
    const outer = square(10, false);
    const { move, line, close } = PathVerb;
    const outline = {
      verbs: new Uint8Array([...outer.verbs, move, line, line, close]),
      points: new Float64Array([...outer.points, 20, 0, 25, 0, 30, 0]),
    };
    const points = [...emboldenOutline(outline, 2).points.slice(8)];
    expect(points).toEqual([20, 0, 25, 0, 30, 0]);
  });

  test('muchos puntos coincidentes seguidos no disparan el trabajo', () => {
    const repeated = 150_000;
    const verbs = new Uint8Array(repeated + 5).fill(PathVerb.line);
    verbs[0] = PathVerb.move;
    verbs[verbs.length - 1] = PathVerb.close;
    const points = new Float64Array((repeated + 4) * 2);
    points.set([10, 0, 10, 10, 0, 10], (repeated + 1) * 2);
    const moved = emboldenOutline({ verbs, points }, 2).points;
    expect([moved[0], moved[1]]).toEqual([-1, -1]);
    expect([moved[repeated * 2], moved[repeated * 2 + 1]]).toEqual([-1, -1]);
  });
});

describe('Grosor pedido por una fuente CJK', () => {
  const request = { names: [], fontWeight: undefined, stemV: undefined, forceBold: false };

  test('el peso 400 no engrosa y el grosor crece en proporción', () => {
    expect(emboldeningFor({ ...request, fontWeight: 400 })).toBe(0);
    expect(emboldeningFor({ ...request, fontWeight: 900 })).toBeCloseTo(0.045, 9);
    expect(emboldeningFor({ ...request, fontWeight: 650 })).toBeCloseTo(0.0225, 9);
    expect(emboldeningFor({ ...request, fontWeight: 100 })).toBeCloseTo(-0.025, 9);
  });

  test('sin peso declarado se usan el nombre y después StemV', () => {
    const bold = emboldeningFor({ ...request, fontWeight: 700 });
    expect(emboldeningFor({ ...request, names: ['SimSun,Bold'], stemV: 80 })).toBe(bold);
    expect(emboldeningFor({ ...request, stemV: 130 })).toBeCloseTo(bold, 9);
    expect(emboldeningFor({ ...request, forceBold: true })).toBe(bold);
    expect(emboldeningFor({ ...request, stemV: 0 })).toBe(0);
  });

  test('un StemV bajo no adelgaza una fuente', () => {
    expect(emboldeningFor({ ...request, stemV: 50 })).toBe(0);
    expect(emboldeningFor({ ...request, names: ['AdobeHeitiStd-Regular'], stemV: 56 })).toBe(0);
  });
});

describe('Región de la sustituta CJK', () => {
  test('reconoce el nombre de las fuentes habituales', () => {
    expect(regionFromName(['ABCDEF+SimSun'])).toBe('GB1');
    expect(regionFromName(['MingLiU'])).toBe('CNS1');
    expect(regionFromName([undefined, 'MS-Mincho'])).toBe('Japan1');
    expect(regionFromName(['BatangChe'])).toBe('Korea1');
    expect(regionFromName(['Desconocida'])).toBeUndefined();
  });

  test('sin nombre decide por la escritura de todos sus caracteres', () => {
    expect(regionFromTexts(['中', 'か'])).toBe('Japan1');
    expect(regionFromTexts(['中', '한'])).toBe('Korea1');
    expect(regionFromTexts(['ㄅ'])).toBe('CNS1');
    expect(regionFromTexts(['中', 'A'])).toBe('GB1');
  });

  test('solo los caracteres CJK justifican cargar una fuente CJK', () => {
    expect(['中', 'か', '한', '、', 'Ａ'].every(isCjkText)).toBeTrue();
    expect(['A', 'é', 'α', 'ש', '🙂', ''].some(isCjkText)).toBeFalse();
  });

  test('/ToUnicode enumera los destinos de sus entradas y rangos', () => {
    const bytes = new TextEncoder().encode(
      '1 beginbfchar <01> <4E2D> endbfchar 2 beginbfrange <02> <03> <3041> <04> <05> [<AC00> <AC01>] endbfrange',
    );
    expect([...parseToUnicodeMap(bytes).map.targets()].sort()).toEqual(['ぁ', '中', '가', '각']);
  });
});

describe('Tabla de símbolos de Windows', () => {
  function drawn(name: string, code: number) {
    return resolvePictographs([name])?.glyphFor(code, undefined);
  }

  test('las casillas y marcas llevan al símbolo de su significado', () => {
    for (const [name, code, text] of [
      ['Wingdings', 0x6f, '\u{1f78f}'],
      ['Wingdings', 0xfc, '✓'],
      ['Wingdings', 0xfd, '\u{1f5f7}'],
      ['Wingdings', 0xfe, '\u{1f5f9}'],
      ['Wingdings 2', 0x52, '☑'],
      ['Wingdings 2', 0x54, '☒'],
    ] as const) {
      const expected = resolvePictographs([name])?.glyphFor(undefined, text);
      expect(expected?.kind).toBe('glyph');
      expect(drawn(name, code)).toEqual(expected);
    }
  });

  test('solo reconoce fuentes de símbolos de Windows', () => {
    expect(resolvePictographs(['ABCDEF+Wingdings3'])).toBeDefined();
    expect(resolvePictographs(['Helvetica'])).toBeUndefined();
  });

  test('un código sin equivalente queda sin glifo y el espacio en blanco', () => {
    expect(drawn('Marlett', 0x6a)?.kind).toBe('missing');
    expect(drawn('Wingdings', 0x20)?.kind).toBe('blank');
  });
});
