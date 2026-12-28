import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import {
  builtInEncodingName,
  builtInEncodingUnicode,
  builtInEncodingUnicodeForName,
} from '../src/fonts/standard-encodings.ts';
import { parseFontProgram } from '../src/fonts/font-program.ts';
import { cmapSource } from '../src/fonts/simple-outline.ts';
import { glyphForUnicodeCodePoint } from '../src/fonts/simple-truetype.ts';
import {
  resolveStandardFallback,
  type StandardFallbackFont,
  type StandardFallbackRequest,
} from '../src/fonts/standard-fonts.ts';

function request(
  names: readonly (string | undefined)[],
  overrides: Partial<StandardFallbackRequest> = {},
): StandardFallbackRequest {
  return {
    names,
    descriptorName: undefined,
    flags: undefined,
    fontWeight: undefined,
    stemV: undefined,
    italicAngle: undefined,
    readable: false,
    ...overrides,
  };
}

function requireFallback(requestValue: StandardFallbackRequest): StandardFallbackFont {
  const fallback = resolveStandardFallback(requestValue);
  if (fallback === undefined) throw new Error('Se esperaba una fuente de repuesto');
  return fallback;
}

describe('Codificaciones integradas de Symbol y ZapfDingbats', () => {
  test('los avances estándar siguen el nombre del glifo incluso con Differences', () => {
    const symbol = requireFallback(request(['Symbol']));
    const dingbats = requireFallback(request(['ZapfDingbats']));
    expect(symbol.advanceForCode(0x41, undefined)).toBe(0.722);
    expect(symbol.advanceForCode(0x20, undefined)).toBe(0.25);
    expect(dingbats.advanceForCode(0x21, undefined)).toBe(0.974);
    expect(dingbats.advanceForCode(0x20, undefined)).toBe(0.278);
    expect(symbol.advanceForCode(0, ['Alpha'])).toBe(0.722);
    expect(dingbats.advanceForCode(0, ['a1'])).toBe(0.974);
  });

  test('Symbol traduce sus códigos a nombres y Unicode estándar', () => {
    expect(builtInEncodingName('Symbol', 0x41)).toBe('Alpha');
    expect(builtInEncodingName('Symbol', 0x61)).toBe('alpha');
    expect(builtInEncodingName('Symbol', 0xa0)).toBe('Euro');
    expect(builtInEncodingUnicode('Symbol', 0x41)).toBe(String.fromCodePoint(0x0391));
    expect(builtInEncodingUnicode('Symbol', 0x61)).toBe(String.fromCodePoint(0x03b1));
    expect(builtInEncodingUnicode('Symbol', 0xa0)).toBe(String.fromCodePoint(0x20ac));
    expect(builtInEncodingUnicode('Symbol', 0xd0)).toBe(String.fromCodePoint(0x2220));
    expect(builtInEncodingUnicode('Symbol', 0x20)).toBe(' ');
    expect(builtInEncodingUnicode('Symbol', 0xff)).toBeUndefined();
  });

  test('ZapfDingbats traduce sus códigos a nombres y Unicode estándar', () => {
    expect(builtInEncodingName('ZapfDingbats', 0x21)).toBe('a1');
    expect(builtInEncodingName('ZapfDingbats', 0x25)).toBe('a4');
    expect(builtInEncodingUnicode('ZapfDingbats', 0x21)).toBe(String.fromCodePoint(0x2701));
    expect(builtInEncodingUnicode('ZapfDingbats', 0x25)).toBe(String.fromCodePoint(0x260e));
    expect(builtInEncodingUnicode('ZapfDingbats', 0xa3)).toBe(String.fromCodePoint(0x2763));
    expect(builtInEncodingUnicode('ZapfDingbats', 0x20)).toBe(' ');
    expect(builtInEncodingUnicode('ZapfDingbats', 0x7f)).toBeUndefined();
  });

  test('los nombres de glifo de ambas codificaciones resuelven a Unicode', () => {
    expect(builtInEncodingUnicodeForName('Symbol', 'alpha')).toBe(String.fromCodePoint(0x03b1));
    expect(builtInEncodingUnicodeForName('Symbol', 'Omega')).toBe(String.fromCodePoint(0x03a9));
    expect(builtInEncodingUnicodeForName('Symbol', 'arrowboth')).toBe(String.fromCodePoint(0x2194));
    expect(builtInEncodingUnicodeForName('ZapfDingbats', 'a4')).toBe(String.fromCodePoint(0x260e));
    expect(builtInEncodingUnicodeForName('ZapfDingbats', 'a191')).toBe(
      String.fromCodePoint(0x27be),
    );
    expect(builtInEncodingUnicodeForName('ZapfDingbats', 'noexiste')).toBeUndefined();
  });
});

describe('Selección de fuentes de repuesto estándar', () => {
  test('las catorce estándar resuelven a su familia, estilo y codificación', () => {
    const helvetica = requireFallback(request(['Helvetica']));
    expect(helvetica.builtInEncoding).toBeUndefined();
    expect(helvetica.advanceForCode(65, undefined)).toBe(0.667);
    expect(helvetica.advanceForCode(105, undefined)).toBe(0.222);

    const helveticaBold = requireFallback(request(['Helvetica-Bold']));
    expect(helveticaBold.advanceForCode(65, undefined)).toBe(0.722);

    const timesItalic = requireFallback(request(['Times-Italic']));
    expect(timesItalic.advanceForCode(65, undefined)).toBe(0.611);
    expect(timesItalic.advanceForCode(87, undefined)).toBe(0.833);

    const timesBoldItalic = requireFallback(request(['Times-BoldItalic']));
    expect(timesBoldItalic.advanceForCode(87, undefined)).toBe(0.889);

    const courier = requireFallback(request(['Courier']));
    expect(courier.advanceForCode(105, undefined)).toBe(0.6);

    expect(requireFallback(request(['Symbol'])).builtInEncoding).toBe('Symbol');
    expect(requireFallback(request(['ZapfDingbats'])).builtInEncoding).toBe('ZapfDingbats');
  });

  test('admite alias comunes, prefijos de subconjunto y nombres en minúsculas', () => {
    const cases: readonly (readonly [string, string, number])[] = [
      ['ArialMT', 'A', 0.667],
      ['Arial-BoldMT', 'A', 0.722],
      ['ABCDEF+Helvetica', 'i', 0.222],
      ['TimesNewRomanPSMT', 'A', 0.722],
      ['TimesNewRomanPS-ItalicMT', 'A', 0.611],
      ['TimesNewRomanPS-BoldMT', 'W', 1],
      ['TimesNewRomanPS-BoldItalicMT', 'W', 0.889],
      ['CourierNewPSMT', 'W', 0.6],
      ['CourierNewPS-BoldMT', 'W', 0.6],
      ['liberationsans-regular', 'A', 0.667],
      ['NimbusSanL-Regu', 'A', 0.667],
      ['NimbusRomNo9L-Regu', 'A', 0.722],
      ['NimbusMonL-Regu', 'A', 0.6],
    ];
    for (const [name, character, expectedWidth] of cases) {
      const fallback = requireFallback(request([name]));
      expect(fallback.advanceForCode(character.charCodeAt(0), undefined)).toBe(expectedWidth);
    }
    expect(requireFallback(request(['SymbolMT'])).builtInEncoding).toBe('Symbol');
    expect(requireFallback(request(['ZapfDingbatsITC'])).builtInEncoding).toBe('ZapfDingbats');
  });

  test('el descriptor aporta estilo, nombre de familia y familia por banderas', () => {
    const bold = requireFallback(request(['Helvetica'], { fontWeight: 700 }));
    expect(bold.advanceForCode(65, undefined)).toBe(0.722);

    const italic = requireFallback(request(['Times-Roman'], { flags: 64, italicAngle: -15 }));
    expect(italic.advanceForCode(65, undefined)).toBe(0.611);

    const descriptorName = requireFallback(
      request(['Desconocida'], { descriptorName: 'Times-Italic', flags: 32 }),
    );
    expect(descriptorName.advanceForCode(65, undefined)).toBe(0.611);

    const fixedPitch = requireFallback(request(['Desconocida'], { flags: 1 }));
    expect(fixedPitch.advanceForCode(105, undefined)).toBe(0.6);

    const serif = requireFallback(request(['Desconocida'], { flags: 2 }));
    expect(serif.advanceForCode(105, undefined)).toBe(0.278);

    for (const flags of [undefined, 0, 32]) {
      const sans = requireFallback(request(['Desconocida'], { flags }));
      expect(sans.advanceForCode(105, undefined)).toBe(0.222);
    }
    expect(resolveStandardFallback(request(['Desconocida'], { flags: 4 }))).toBeUndefined();
    expect(
      resolveStandardFallback(request(['Desconocida'], { flags: 4, readable: true })),
    ).toBeDefined();
  });

  test('un /StemV grueso hace negrita una fuente de familia desconocida', () => {
    const heavy = requireFallback(request(['Impact'], { flags: 32, fontWeight: 400, stemV: 204 }));
    expect(heavy.advanceForCode(105, undefined)).toBe(0.278);
    const regular = requireFallback(request(['Impact'], { flags: 32, stemV: 88 }));
    expect(regular.advanceForCode(105, undefined)).toBe(0.222);
    const known = requireFallback(request(['Helvetica'], { stemV: 204 }));
    expect(known.advanceForCode(105, undefined)).toBe(0.222);
  });

  test('un /.notdef avanza lo que el espacio de la fuente', () => {
    for (const [name, width] of [
      ['Times-Roman', 0.25],
      ['Helvetica', 0.278],
      ['Courier', 0.6],
    ] as const) {
      const names = Array.from({ length: 256 }, (_, code) => (code === 32 ? '.notdef' : undefined));
      const font = requireFallback(request([name]));
      expect(font.advanceForCode(32, names)).toBe(width);
      expect(font.glyphForCode(32, names)).toBeUndefined();
    }
  });

  test('respeta /Encoding y /Differences al resolver Unicode y glifos', () => {
    const text = requireFallback(request(['Helvetica']));
    expect(text.unicodeForCode(65, undefined)).toBe('A');

    const names: (string | undefined)[] = new Array(256);
    names[65] = 'B';
    expect(text.unicodeForCode(65, names)).toBe('B');
    expect(text.glyphForCode(65, names)?.glyph).toBeGreaterThan(0);

    const symbol = requireFallback(request(['Symbol']));
    expect(symbol.unicodeForCode(65, undefined)).toBe(String.fromCodePoint(0x0391));
    expect(symbol.unicodeForCode(97, undefined)).toBe(String.fromCodePoint(0x03b1));

    const symbolNames: (string | undefined)[] = new Array(256);
    symbolNames[65] = 'alpha';
    expect(symbol.unicodeForCode(65, symbolNames)).toBe(String.fromCodePoint(0x03b1));
    expect(symbol.unicodeForCode(66, symbolNames)).toBe(String.fromCodePoint(0x0392));

    const winAnsi: (string | undefined)[] = new Array(256);
    winAnsi[65] = 'A';
    expect(symbol.unicodeForCode(65, winAnsi)).toBe('A');

    const dingbats = requireFallback(request(['ZapfDingbats']));
    const dingbatNames: (string | undefined)[] = new Array(256);
    dingbatNames[65] = 'a4';
    expect(dingbats.unicodeForCode(65, undefined)).toBe(String.fromCodePoint(0x2721));
    expect(dingbats.unicodeForCode(65, dingbatNames)).toBe(String.fromCodePoint(0x260e));
  });

  test('todos los códigos con Unicode de Symbol y ZapfDingbats encuentran glifo', () => {
    for (const name of ['Symbol', 'ZapfDingbats'] as const) {
      const fallback = requireFallback(request([name]));
      for (let code = 0; code < 256; code++) {
        const unicode = fallback.unicodeForCode(code, undefined);
        if (unicode === undefined) continue;
        const glyph = fallback.glyphForCode(code, undefined);
        expect(glyph === undefined ? `${name} ${code} ${unicode}` : 'ok').toBe('ok');
        if (glyph === undefined || unicode === ' ') continue;
        expect(glyph.font.outline(glyph.glyph).verbs.length).toBeGreaterThan(0);
      }
    }
  });

  test('los glifos y contornos se cargan de forma perezosa y en cadena', () => {
    const sans = requireFallback(request(['Helvetica']));
    const glyph = sans.glyphForCode(65, undefined);
    expect(glyph).toBeDefined();
    if (glyph === undefined) return;
    expect(glyph.font.glyphCount).toBeGreaterThan(0);
    expect(glyph.font.outline(glyph.glyph).verbs.length).toBeGreaterThan(0);

    const symbol = requireFallback(request(['Symbol']));
    expect(symbol.glyphForCode(0x41, undefined)?.glyph).toBeGreaterThan(0);
    expect(symbol.glyphForCode(0xb0, undefined)?.glyph).toBeGreaterThan(0);
    expect(symbol.glyphForCode(0x20, undefined)?.glyph).toBeGreaterThan(0);

    const dingbats = requireFallback(request(['ZapfDingbats']));
    expect(dingbats.glyphForCode(0x21, undefined)?.glyph).toBeGreaterThan(0);

    expect(sans.glyphForCode(0x100, undefined)).toBeUndefined();
    expect(sans.glyphForUnicode('fi')).toBeUndefined();
    expect(sans.glyphForUnicode('A')).toBeDefined();
    expect(requireFallback(request(['Helvetica'])).glyphForCode(65, undefined)).toBeDefined();
  });
});

function glyphCountOf(file: string): number {
  const bytes = readFileSync(new URL(`../src/fonts/fallback/${file}`, import.meta.url));
  return parseFontProgram(new Uint8Array(bytes)).font.glyphCount;
}

function exitCodeOfCheck(check: string): number | null {
  return Bun.spawnSync({ cmd: [process.execPath, 'test', check], cwd: `${import.meta.dir}/..` })
    .exitCode;
}

function faceGlyphCount(name: string, text = 'A'): number | undefined {
  return requireFallback(request([name])).glyphForUnicode(text)?.font.glyphCount;
}

function outlineOfFile(file: string): number[] {
  const bytes = readFileSync(new URL(`../src/fonts/fallback/${file}`, import.meta.url));
  const program = parseFontProgram(new Uint8Array(bytes));
  const source =
    program.kind === 'truetype' ? program.font : cmapSource(program.font, program.cmaps);
  return [...program.font.outline(glyphForUnicodeCodePoint(source, 0x52)).points];
}

function faceOutline(name: string): number[] {
  const found = requireFallback(request([name])).glyphForUnicode('R');
  return found === undefined ? [] : [...found.font.outline(found.glyph).points];
}

describe('Estilos abreviados de las Nimbus', () => {
  test('cada abreviatura elige su estilo', () => {
    const cases = [
      ['NimbusRomNo9L-Regu', 'XITS-Regular.otf'],
      ['NimbusRomNo9L-ReguItal', 'XITS-Italic.otf'],
      ['NimbusRomNo9L-Medi', 'XITS-Bold.otf'],
      ['ABCDEF+NimbusRomNo9L-MediItal', 'XITS-BoldItalic.otf'],
      ['NimbusSanL-Regu', 'LiberationSans-Regular.ttf'],
      ['NimbusSanL-ReguItal', 'LiberationSans-Italic.ttf'],
      ['NimbusSanL-Bold', 'LiberationSans-Bold.ttf'],
      ['NimbusSanL-BoldItal', 'LiberationSans-BoldItalic.ttf'],
      ['NimbusMonL-ReguObli', 'LiberationMono-Italic.ttf'],
      ['NimbusMonL-Bold', 'LiberationMono-Bold.ttf'],
      ['NimbusMonL-BoldObli', 'LiberationMono-BoldItalic.ttf'],
    ] as const;
    for (const [name, file] of cases) {
      expect({ name, outline: faceOutline(name) }).toEqual({ name, outline: outlineOfFile(file) });
    }
  });

  test('Medium no es negrita y la abreviatura Medi solo vale en las Nimbus', () => {
    expect(faceOutline('NimbusRoman-Medium')).toEqual(outlineOfFile('XITS-Regular.otf'));
    for (const name of ['Univers-Medium', 'Roboto-MediumItalic', 'Helvetica-Medi']) {
      const file = name.endsWith('Italic') ? 'Italic' : 'Regular';
      expect(faceOutline(name)).toEqual(outlineOfFile(`LiberationSans-${file}.ttf`));
    }
  });
});

describe('Sustituta de Times', () => {
  test('los cuatro estilos de Times y NimbusRom se dibujan con XITS', () => {
    const cases = [
      ['Times-Roman', 'XITS-Regular.otf'],
      ['Times-Bold', 'XITS-Bold.otf'],
      ['Times-Italic', 'XITS-Italic.otf'],
      ['Times-BoldItalic', 'XITS-BoldItalic.otf'],
      ['ABCDEF+Times,Bold', 'XITS-Bold.otf'],
      ['NimbusRomNo9L-Regu', 'XITS-Regular.otf'],
      ['NimbusRoman-BoldItalic', 'XITS-BoldItalic.otf'],
    ] as const;
    for (const [name, file] of cases) expect(faceGlyphCount(name)).toBe(glyphCountOf(file));
  });

  test('TimesNewRoman y las demás serif siguen con Liberation Serif', () => {
    const regular = glyphCountOf('LiberationSerif-Regular.ttf');
    for (const name of ['TimesNewRoman', 'TimesNewRomanPSMT', 'Times New Roman', 'Georgia']) {
      expect(faceGlyphCount(name)).toBe(regular);
    }
    expect(faceGlyphCount('TimesNewRoman,Italic')).toBe(glyphCountOf('LiberationSerif-Italic.ttf'));
  });

  test('un glifo que falta en XITS sale de Liberation Serif', () => {
    expect(faceGlyphCount('Times-Italic', '\u2260')).toBe(
      glyphCountOf('LiberationSerif-Italic.ttf'),
    );
    expect(faceGlyphCount('Times-Roman', '\u2260')).toBe(glyphCountOf('XITS-Regular.otf'));
  });

  test('con /Widths no analiza las medidas de Liberation Serif', () => {
    expect(exitCodeOfCheck('./tests/fallback-reads.check.ts')).toBe(0);
  });

  test('conserva los avances estándar donde XITS mide otra cosa', () => {
    const times = requireFallback(request(['Times-Roman']));
    expect(times.advanceForCode(0x2b, undefined)).toBe(0.564);
    expect(times.advanceForCode(0x41, undefined)).toBe(0.722);
    expect(requireFallback(request(['Times-Bold'])).advanceForCode(0x3d, undefined)).toBe(0.57);
  });
});

describe('Recursos y licencias de las fuentes de repuesto', () => {
  const directory = new URL('../src/fonts/fallback/', import.meta.url);

  test('incluye solo las diecinueve fuentes y las licencias necesarias', () => {
    const files = readdirSync(directory).sort();
    expect(files).toEqual([
      'LICENSE-SIL',
      'LiberationMono-Bold.ttf',
      'LiberationMono-BoldItalic.ttf',
      'LiberationMono-Italic.ttf',
      'LiberationMono-Regular.ttf',
      'LiberationSans-Bold.ttf',
      'LiberationSans-BoldItalic.ttf',
      'LiberationSans-Italic.ttf',
      'LiberationSans-Regular.ttf',
      'LiberationSerif-Bold.ttf',
      'LiberationSerif-BoldItalic.ttf',
      'LiberationSerif-Italic.ttf',
      'LiberationSerif-Regular.ttf',
      'NotoSansMath-OFL.txt',
      'NotoSansMath-Regular.ttf',
      'NotoSansSymbols-OFL.txt',
      'NotoSansSymbols.ttf',
      'NotoSansSymbols2-OFL.txt',
      'NotoSansSymbols2-Regular.ttf',
      'XITS-Bold.otf',
      'XITS-BoldItalic.otf',
      'XITS-FONTLOG.txt',
      'XITS-Italic.otf',
      'XITS-OFL.txt',
      'XITS-Regular.otf',
    ]);
    for (const name of files.filter((file) => /\.(?:ttf|otf)$/.test(file))) {
      expect(readFileSync(new URL(name, directory)).length).toBeGreaterThan(100_000);
    }
  });

  test('conserva las licencias SIL y OFL de los tres Noto', () => {
    const liberation = readFileSync(new URL('LICENSE-SIL', directory), 'utf8');
    expect(liberation).toContain('SIL OPEN FONT LICENSE');
    expect(liberation).toContain('Reserved Font Name Liberation');
    for (const name of ['NotoSansMath', 'NotoSansSymbols', 'NotoSansSymbols2']) {
      const license = readFileSync(new URL(`${name}-OFL.txt`, directory), 'utf8');
      expect(license).toContain('SIL OPEN FONT LICENSE');
      expect(license).toContain('The Noto Project Authors');
    }
  });

  test('conserva la licencia OFL y el registro de cambios de XITS', () => {
    const license = readFileSync(new URL('XITS-OFL.txt', directory), 'utf8');
    expect(license).toContain('SIL OPEN FONT LICENSE');
    expect(license).toContain('Reserved Font Name STIX Fonts');
    expect(readFileSync(new URL('XITS-FONTLOG.txt', directory), 'utf8')).toContain('XITS');
  });

  test('la documentación declara procedencia, licencias y límites', () => {
    const docs = readFileSync(new URL('../docs/fuentes-sustitutas.md', import.meta.url), 'utf8');
    expect(docs).toContain('Liberation');
    expect(docs).toContain('https://mirrors.ctan.org/fonts/xits/');
    expect(docs).toContain('1.302');
    expect(docs).toContain('NotoSansMath');
    expect(docs).toContain('NotoSansSymbols');
    expect(docs).toContain('OFL');
    expect(docs).toContain('b6a58c42ef962e0201fb4b7f932d6d96bf523e54');
    expect(docs).toContain('d50d12f162efc7bde4ce60f64b03949c56c9f317');
    expect(docs).toContain('Type0');
  });
});
