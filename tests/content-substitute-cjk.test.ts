import { describe, expect, test } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import { buildType0Pdf, type Type0FontSpec } from './type0-fixtures.ts';

const PAGE = 200;
const SIZE = 150;

function toUnicode(text: string): string {
  const entries = [...text].map((character, index) => {
    const code = (index + 1).toString(16).padStart(4, '0');
    const units = Array.from({ length: character.length }, (_, unit) =>
      character.charCodeAt(unit).toString(16).padStart(4, '0'),
    ).join('');
    return `<${code}> <${units}>`;
  });
  return `${entries.length} beginbfchar\n${entries.join('\n')}\nendbfchar`;
}

type FontOptions = {
  readonly name?: string;
  readonly text: string;
  readonly ordering?: string;
  readonly descriptor?: string;
  readonly vertical?: boolean;
};

function identityFont(options: FontOptions): Type0FontSpec {
  return {
    name: options.name ?? 'FuenteSinIncrustar',
    encoding: options.vertical === true ? 'Identity-V' : 'Identity-H',
    toUnicode: toUnicode(options.text),
    descendant: {
      ordering: options.ordering ?? 'Identity',
      program: { entry: 'none' },
      cidFontExtra: '/DW 1000',
      descriptorExtra: options.descriptor ?? '',
    },
  };
}

function render(font: Type0FontSpec, code = 1) {
  const origin = font.encoding === 'Identity-V' ? '100 175' : '25 50';
  const hex = code.toString(16).padStart(4, '0');
  const document = openDocument(
    buildType0Pdf({
      fonts: [font],
      content: `BT /F1 ${SIZE} Tf ${origin} Td <${hex}> Tj ET`,
      mediaBox: `[0 0 ${PAGE} ${PAGE}]`,
    }),
  );
  const result = document.renderPage(0, PAGE);
  const items = document.pageText(0).glyphs;
  let ink = 0;
  for (let index = 0; index < result.surface.pixels.length; index += 4) {
    ink += 255 - (result.surface.pixels[index] ?? 255);
  }
  return {
    ink,
    pixels: Buffer.from(result.surface.pixels),
    problems: result.problemCount,
    text: items.map((item) => item.text).join(''),
    width: items[0]?.width,
  };
}

function draw(options: FontOptions) {
  return render(identityFont(options));
}

function collectionPixels(ordering: string, text: string) {
  return draw({ ordering, text }).pixels;
}

describe('Type0 Identity con ToUnicode hacia caracteres CJK', () => {
  test('un ideograma deja tinta y conserva su texto', () => {
    const result = draw({ name: 'SimSun', text: '中' });
    expect(result.problems).toBe(0);
    expect(result.ink).toBeGreaterThan(0);
    expect(result.text).toBe('中');
  });

  const byName: readonly (readonly [string, string])[] = [
    ['SimSun', 'GB1'],
    ['ABCDEF+MS#20Mincho', 'Japan1'],
    ['PMingLiU', 'CNS1'],
    ['Batang', 'Korea1'],
  ];
  for (const [name, ordering] of byName) {
    test(`el nombre ${name} elige la sustituta de ${ordering}`, () => {
      expect(draw({ name, text: '骨' }).pixels).toEqual(collectionPixels(ordering, '骨'));
    });
  }

  test('sin nombre conocido, los ideogramas se dibujan con la sustituta SC', () => {
    expect(draw({ text: '骨' }).pixels).toEqual(collectionPixels('GB1', '骨'));
  });

  test('con kana en su ToUnicode, los ideogramas se dibujan con la sustituta JP', () => {
    expect(draw({ text: '骨か' }).pixels).toEqual(collectionPixels('Japan1', '骨'));
    expect(draw({ text: 'か' }).pixels).toEqual(collectionPixels('Japan1', 'か'));
  });

  test('con hangul en su ToUnicode se usa la sustituta KR', () => {
    expect(draw({ text: '한' }).pixels).toEqual(collectionPixels('Korea1', '한'));
    expect(draw({ text: '骨한' }).pixels).toEqual(collectionPixels('Korea1', '骨'));
  });

  test('una ordenación ajena a las cuatro colecciones se trata como Identity', () => {
    const result = draw({ ordering: 'Propia', text: '中' });
    expect(result.ink).toBeGreaterThan(0);
  });

  test('la sustituta latina sigue teniendo preferencia', () => {
    expect(draw({ name: 'SimSun', text: 'A' }).pixels).not.toEqual(collectionPixels('GB1', 'A'));
  });
});

describe('Caracteres que la región preferida no tiene', () => {
  const missing = [
    ['か한', 2, 'Korea1', '한'],
    ['한か', 1, 'Korea1', '한'],
    ['か龘', 2, 'GB1', '龘'],
    ['龘か', 1, 'GB1', '龘'],
    ['한𠀋', 2, 'Japan1', '𠀋'],
  ] as const;

  for (const vertical of [false, true]) {
    test(`se toman de otra región, en cualquier orden (vertical: ${vertical})`, () => {
      for (const [text, code, ordering, character] of missing) {
        const result = render(identityFont({ text, vertical }), code);
        const expected = draw({ ordering, text: character, vertical });
        expect(expected.ink).toBeGreaterThan(0);
        expect({ text, problems: result.problems }).toEqual({ text, problems: 0 });
        expect({ text, equal: result.pixels.equals(expected.pixels) }).toEqual({
          text,
          equal: true,
        });
      }
    });
  }

  for (const vertical of [false, true]) {
    test(`también en las colecciones de Adobe (vertical: ${vertical})`, () => {
      const result = draw({ ordering: 'Korea1', text: '隙', vertical });
      expect(result.pixels).toEqual(draw({ ordering: 'GB1', text: '隙', vertical }).pixels);
      expect(result.ink).toBeGreaterThan(0);
      expect(result.problems).toBe(0);
    });
  }

  test('la región de la fuente no depende del orden de los caracteres', () => {
    const first = render(identityFont({ text: 'か한海' }), 3);
    const second = render(identityFont({ text: '한か海' }), 3);
    expect(first.pixels).toEqual(second.pixels);
    expect(first.pixels).toEqual(draw({ ordering: 'Japan1', text: '海' }).pixels);
  });

  test.each(['Identity', 'Korea1'])(
    'un carácter CJK que ninguna región tiene avisa en %s',
    (ordering) => {
      const toUnicode = '1 beginbfchar\n<fff0> <d87adff0>\nendbfchar';
      const result = render({ ...identityFont({ ordering, text: 'A' }), toUnicode }, 0xfff0);
      expect(result.ink).toBe(0);
      expect(result.problems).toBe(1);
      expect(result.text).toBe('\u{2ebf0}');
    },
  );
});

describe('Grosor de la sustituta CJK', () => {
  const weighted = (descriptor: string, name = 'FuenteCJK') =>
    draw({ name, ordering: 'GB1', text: '中', descriptor });

  test('el peso 900 se dibuja más grueso que el 400 sin cambiar avances ni texto', () => {
    const regular = weighted('/FontWeight 400');
    const black = weighted('/FontWeight 900');
    expect(black.ink).toBeGreaterThan(regular.ink * 1.2);
    expect(black.width).toBe(regular.width);
    expect(black.text).toBe(regular.text);
  });

  test('el grosor crece con el peso y las finas adelgazan', () => {
    const inks = [100, 300, 400, 500, 700, 900].map(
      (weight) => weighted(`/FontWeight ${weight}`).ink,
    );
    expect(inks).toEqual([...inks].sort((a, b) => a - b));
    expect(new Set(inks).size).toBe(inks.length);
  });

  test('StemV, ForceBold y el nombre también piden negrita', () => {
    const regular = weighted('');
    expect(weighted('/StemV 80').pixels).toEqual(regular.pixels);
    expect(weighted('/StemV 140').ink).toBeGreaterThan(regular.ink);
    expect(weighted('/Flags 262148').ink).toBeGreaterThan(regular.ink);
    expect(weighted('', 'SimSun,Bold').ink).toBeGreaterThan(regular.ink);
    expect(weighted('/FontWeight 400', 'FuenteCJK-Bold').ink).toBeGreaterThan(regular.ink);
    expect(weighted('', 'FuenteCJK-Light').ink).toBeLessThan(regular.ink);
  });

  test('una Type0 Identity en negrita también engrosa su sustituta CJK', () => {
    const regular = draw({ name: 'SimSun', text: '中' });
    const bold = draw({ name: 'SimSun', text: '中', descriptor: '/FontWeight 700' });
    expect(bold.ink).toBeGreaterThan(regular.ink * 1.1);
  });
});
