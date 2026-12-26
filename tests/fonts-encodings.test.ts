import { describe, expect, test } from 'bun:test';
import { baseEncoding, type EncodingName } from '../src/fonts/encodings.ts';
import { unicodeForGlyphName } from '../src/fonts/glyph-names.ts';
import { MAC_STANDARD_NAMES } from './truetype-builder.ts';

const ENCODING_NAMES: readonly EncodingName[] = [
  'StandardEncoding',
  'WinAnsiEncoding',
  'MacRomanEncoding',
];

describe('Codificaciones base', () => {
  test.each(ENCODING_NAMES)('%s tiene 256 entradas y se cachea', (name) => {
    const encoding = baseEncoding(name);
    expect(encoding).toHaveLength(256);
    expect(baseEncoding(name)).toBe(encoding);
  });

  test('las comillas, guiones y tildes difieren entre codificaciones', () => {
    const standard = baseEncoding('StandardEncoding');
    const winAnsi = baseEncoding('WinAnsiEncoding');
    const macRoman = baseEncoding('MacRomanEncoding');
    expect([
      standard[0x27],
      winAnsi[0x27],
      macRoman[0x27],
      standard[0x60],
      winAnsi[0x60],
      macRoman[0x60],
      winAnsi[0x91],
      winAnsi[0x92],
      winAnsi[0x93],
      winAnsi[0x94],
      macRoman[0xd2],
      macRoman[0xd3],
      macRoman[0xd4],
      macRoman[0xd5],
      standard[0xaa],
      standard[0xab],
    ]).toEqual([
      'quoteright',
      'quotesingle',
      'quotesingle',
      'quoteleft',
      'grave',
      'grave',
      'quoteleft',
      'quoteright',
      'quotedblleft',
      'quotedblright',
      'quotedblleft',
      'quotedblright',
      'quoteleft',
      'quoteright',
      'quotedblleft',
      'guillemotleft',
    ]);
    expect([standard[0xb1], winAnsi[0x96], winAnsi[0x97], macRoman[0xd0], macRoman[0xd1]]).toEqual([
      'endash',
      'endash',
      'emdash',
      'endash',
      'emdash',
    ]);
    expect([standard[0xf5], winAnsi[0x98], winAnsi[0xe3], winAnsi[0xf5], macRoman[0x96]]).toEqual([
      'dotlessi',
      'tilde',
      'atilde',
      'otilde',
      'ntilde',
    ]);
  });

  test('WinAnsi tiene Euro, espacio duro, guion y bullets en los huecos', () => {
    const winAnsi = baseEncoding('WinAnsiEncoding');
    expect(winAnsi[0x80]).toBe('Euro');
    expect(winAnsi[0xa0]).toBe('space');
    expect(winAnsi[0xad]).toBe('hyphen');
    expect(winAnsi[0xb7]).toBe('periodcentered');
    expect([0x7f, 0x81, 0x8d, 0x8f, 0x90, 0x9d].map((code) => winAnsi[code])).toEqual([
      'bullet',
      'bullet',
      'bullet',
      'bullet',
      'bullet',
      'bullet',
    ]);
    expect(winAnsi[0x95]).toBe('bullet');
    expect(winAnsi[0x00]).toBeUndefined();
    expect(winAnsi[0x1f]).toBeUndefined();
    expect(winAnsi[0x20]).toBe('space');
  });

  test('MacRoman tiene espacio en 0xCA y los nombres propios de Macintosh', () => {
    const macRoman = baseEncoding('MacRomanEncoding');
    expect(macRoman[0x80]).toBe('Adieresis');
    expect(macRoman[0xa0]).toBe('dagger');
    expect(macRoman[0xad]).toBe('notequal');
    expect(macRoman[0xb7]).toBe('summation');
    expect(macRoman[0xaa]).toBe('trademark');
    expect(macRoman[0xca]).toBe('space');
    expect(macRoman[0x7f]).toBeUndefined();
    expect(macRoman[0x00]).toBeUndefined();
  });

  test('Standard tiene guilsinglright en 0xAD, ring en 0xCA y bullet en 0xB7', () => {
    const standard = baseEncoding('StandardEncoding');
    expect(standard[0xad]).toBe('guilsinglright');
    expect(standard[0xb7]).toBe('bullet');
    expect(standard[0xca]).toBe('ring');
    expect(standard[0xd0]).toBe('emdash');
    expect(standard[0x80]).toBeUndefined();
    expect(standard[0xa0]).toBeUndefined();
    expect(standard[0x7f]).toBeUndefined();
  });
});

describe('unicodeForGlyphName', () => {
  test('todos los nombres de las tres codificaciones tienen Unicode', () => {
    for (const name of ENCODING_NAMES) {
      for (const glyphName of baseEncoding(name)) {
        if (glyphName === undefined) continue;
        expect(unicodeForGlyphName(glyphName)).toBeString();
      }
    }
  });

  test('cubre los 258 nombres estándar de Macintosh salvo .notdef', () => {
    for (const glyphName of MAC_STANDARD_NAMES) {
      if (glyphName === '.notdef') {
        expect(unicodeForGlyphName(glyphName)).toBeUndefined();
      } else {
        expect(unicodeForGlyphName(glyphName)).toBeString();
      }
    }
    expect(unicodeForGlyphName('.null')).toBe('\u0000');
    expect(unicodeForGlyphName('nonmarkingreturn')).toBe('\r');
    expect(unicodeForGlyphName('apple')).toBe('\uf8ff');
    expect(unicodeForGlyphName('nonbreakingspace')).toBe('\u00a0');
  });

  test.each([
    ['A', 'A'],
    ['space', ' '],
    ['Euro', '€'],
    ['bullet', '•'],
    ['quoteright', '’'],
    ['quoteleft', '‘'],
    ['quotesingle', "'"],
    ['fi', '\ufb01'],
    ['fl', '\ufb02'],
    ['ff', '\ufb00'],
    ['ffi', '\ufb03'],
    ['ffl', '\ufb04'],
    ['st', '\ufb06'],
    ['IJ', '\u0132'],
    ['ij', '\u0133'],
    ['germandbls', 'ß'],
    ['Omega', '\u2126'],
    ['Delta', '\u2206'],
    ['mu', '\u00b5'],
    ['fraction', '\u2044'],
    ['minus', '\u2212'],
    ['periodcentered', '\u00b7'],
    ['endash', '\u2013'],
    ['emdash', '\u2014'],
    ['ellipsis', '\u2026'],
    ['quotedblleft', '\u201c'],
    ['guillemotleft', '\u00ab'],
    ['atilde', 'ã'],
    ['otilde', 'õ'],
    ['currency', '\u00a4'],
    ['florin', '\u0192'],
  ])('mapea %s a %j', (name, expected) => {
    expect(unicodeForGlyphName(name)).toBe(expected);
  });

  test('resuelve los nombres uniXXXX con uno o varios grupos', () => {
    expect(unicodeForGlyphName('uni0041')).toBe('A');
    expect(unicodeForGlyphName('uni00410042')).toBe('AB');
    expect(unicodeForGlyphName('uni20AC0308')).toBe('€\u0308');
    expect(unicodeForGlyphName('uniFFFF')).toBe('\uffff');
    expect(unicodeForGlyphName('uni004')).toBeUndefined();
    expect(unicodeForGlyphName('uniG000')).toBeUndefined();
    expect(unicodeForGlyphName('uniD800')).toBeUndefined();
    expect(unicodeForGlyphName('uniD801DC0C')).toBeUndefined();
    expect(unicodeForGlyphName('uni20ac')).toBeUndefined();
    expect(unicodeForGlyphName('uni')).toBeUndefined();
  });

  test('resuelve los nombres uXXXX hasta uXXXXXX y rechaza fuera de rango', () => {
    expect(unicodeForGlyphName('u0041')).toBe('A');
    expect(unicodeForGlyphName('u000041')).toBe('A');
    expect(unicodeForGlyphName('u1040C')).toBe('\u{1040c}');
    expect(unicodeForGlyphName('u1F600')).toBe('😀');
    expect(unicodeForGlyphName('u123')).toBeUndefined();
    expect(unicodeForGlyphName('u1234567')).toBeUndefined();
    expect(unicodeForGlyphName('u004G')).toBeUndefined();
    expect(unicodeForGlyphName('uD800')).toBeUndefined();
    expect(unicodeForGlyphName('u110000')).toBeUndefined();
    expect(unicodeForGlyphName('uffffff')).toBeUndefined();
    expect(unicodeForGlyphName('u')).toBe('u');
  });

  test('quita sufijos tras el primer punto', () => {
    expect(unicodeForGlyphName('A.alt')).toBe('A');
    expect(unicodeForGlyphName('uni0041.sc')).toBe('A');
    expect(unicodeForGlyphName('fi.alt')).toBe('\ufb01');
    expect(unicodeForGlyphName('A.')).toBe('A');
    expect(unicodeForGlyphName('A..alt')).toBe('A');
    expect(unicodeForGlyphName('T_h.swash')).toBe('Th');
    expect(unicodeForGlyphName('A.foo.alt')).toBe('A');
  });

  test('compone nombres separados por guion bajo', () => {
    expect(unicodeForGlyphName('f_i')).toBe('fi');
    expect(unicodeForGlyphName('f_f_i')).toBe('ffi');
    expect(unicodeForGlyphName('uni0041_u0042')).toBe('AB');
    expect(unicodeForGlyphName('uni0041_uni0042_u0043')).toBe('ABC');
    expect(unicodeForGlyphName('quotesingle_quotesingle')).toBe("''");
    expect(unicodeForGlyphName('f_i.alt')).toBe('fi');
    expect(unicodeForGlyphName('A_foo')).toBeUndefined();
    expect(unicodeForGlyphName('_A')).toBeUndefined();
    expect(unicodeForGlyphName('A_')).toBeUndefined();
    expect(unicodeForGlyphName('A__B')).toBeUndefined();
    expect(unicodeForGlyphName('_')).toBeUndefined();
  });

  test('rechaza nombres desconocidos y los que no deben interpretarse', () => {
    expect(unicodeForGlyphName('')).toBeUndefined();
    expect(unicodeForGlyphName('foo')).toBeUndefined();
    expect(unicodeForGlyphName('g123')).toBeUndefined();
    expect(unicodeForGlyphName('glyph123')).toBeUndefined();
    expect(unicodeForGlyphName('cid123')).toBeUndefined();
    expect(unicodeForGlyphName('.notdef')).toBeUndefined();
    expect(unicodeForGlyphName('.null.alt')).toBeUndefined();
  });
});
