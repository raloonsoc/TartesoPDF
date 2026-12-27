import { describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { regionFromName } from '../src/fonts/cjk-region.ts';
import { cjkStyleFromNames } from '../src/fonts/cjk-style.ts';
import { fontNameWords } from '../src/fonts/font-family.ts';
import { draw, identityDocument } from './cjk-substitute-fixtures.ts';

const SERIF = '/Flags 6';
const CJK_ASSET = /^Noto(?:Sans|Serif)(?:JP|SC|TC|KR)-/;
const COLUMN = 88;
const PROBE = fileURLToPath(new URL('./cjk-asset-probe.ts', import.meta.url));

function strokeThicknesses(pixels: Buffer, width: number): number[] {
  const thicknesses: number[] = [];
  let current = 0;
  for (let offset = COLUMN * 4; offset < pixels.length; offset += width * 4) {
    const coverage = 1 - (pixels[offset] ?? 255) / 255;
    if (coverage > 0.02) {
      current += coverage;
    } else if (current > 0) {
      thicknesses.push(current);
      current = 0;
    }
  }
  return thicknesses;
}

describe('Serif al sustituir fuentes CJK', () => {
  const collections = [
    ['Japan1', '永'],
    ['GB1', '永'],
    ['CNS1', '永'],
    ['Korea1', '한'],
  ] as const;

  for (const [ordering, text] of collections) {
    test(`la bandera serif de ${ordering} no se dibuja igual que una de palo seco`, () => {
      const sans = draw({ ordering, text });
      const serif = draw({ ordering, text, descriptor: SERIF });
      expect(serif.ink).toBeGreaterThan(0);
      expect(serif.problems).toBe(0);
      expect(serif.text).toBe(text);
      expect(serif.width).toBe(sans.width);
      expect(serif.pixels.equals(sans.pixels)).toBe(false);
    });
  }

  test('una Type0 Identity con la bandera serif también usa la serif', () => {
    const serif = draw({ text: '永', descriptor: SERIF });
    expect(serif.pixels).toEqual(draw({ ordering: 'GB1', text: '永', descriptor: SERIF }).pixels);
    expect(serif.pixels.equals(draw({ text: '永' }).pixels)).toBe(false);
  });

  const serifNames = [
    ['MS-Mincho', 'Japan1'],
    ['ABCDEF+SimSun', 'GB1'],
    ['MingLiU', 'CNS1'],
    ['Batang', 'Korea1'],
    ['FangSong', 'GB1'],
    ['KaiTi', 'GB1'],
  ] as const;

  for (const [name, ordering] of serifNames) {
    test(`el nombre ${name} pide la serif sin bandera`, () => {
      const named = draw({ name, ordering, text: '永' });
      expect(named.pixels).toEqual(draw({ ordering, text: '永', descriptor: SERIF }).pixels);
    });
  }

  const sansNames = [
    ['MS-Gothic', 'Japan1'],
    ['SimHei', 'GB1'],
    ['Microsoft#20YaHei', 'GB1'],
    ['Gulim', 'Korea1'],
    ['Arial', 'GB1'],
  ] as const;

  for (const [name, ordering] of sansNames) {
    test(`el nombre ${name} manda sobre la bandera serif`, () => {
      const named = draw({ name, ordering, text: '永', descriptor: SERIF });
      expect(named.pixels).toEqual(draw({ ordering, text: '永' }).pixels);
    });
  }

  test('un carácter fuera del recorte se toma de la sans de la misma región', () => {
    const serif = draw({ ordering: 'Japan1', text: '髙', descriptor: SERIF });
    expect(serif.ink).toBeGreaterThan(0);
    expect(serif.pixels).toEqual(draw({ ordering: 'Japan1', text: '髙' }).pixels);
  });

  test('un carácter que la región no tiene se toma de la sans de otra', () => {
    const serif = draw({ ordering: 'Japan1', text: '们', descriptor: SERIF });
    expect(serif.ink).toBeGreaterThan(0);
    expect(serif.pixels).toEqual(draw({ ordering: 'GB1', text: '们' }).pixels);
  });

  test.each(['ー', '（', '。'])('en vertical, %s usa la forma vertical de la serif', (text) => {
    const options = { ordering: 'Japan1', text, descriptor: SERIF };
    const vertical = draw({ ...options, vertical: true });
    const sans = draw({ ordering: 'Japan1', text, vertical: true });
    const upright = draw({ ordering: 'Japan1', text, descriptor: SERIF });
    expect(vertical.ink).toBeGreaterThan(0);
    expect(vertical.pixels.equals(sans.pixels)).toBe(false);
    expect(vertical.pixels.equals(upright.pixels)).toBe(false);
  });
});

describe('Grosor de la serif CJK', () => {
  const weighted = (weight: number, text: string, ordering = 'GB1') =>
    draw({ ordering, text, descriptor: `${SERIF} /FontWeight ${weight}` });

  test('el peso 900 se dibuja más grueso sin cambiar avances', () => {
    const regular = weighted(400, '永');
    const black = weighted(900, '永');
    expect(black.ink).toBeGreaterThan(regular.ink * 1.2);
    expect(black.width).toBe(regular.width);
  });

  test('la fina más extrema no rompe los trazos horizontales', () => {
    const regular = strokeThicknesses(weighted(400, '目').pixels, 200);
    const thin = strokeThicknesses(weighted(100, '目').pixels, 200);
    expect(regular.length).toBe(4);
    expect(thin.length).toBe(4);
    for (const [index, thickness] of thin.entries()) {
      expect(thickness).toBeGreaterThan((regular[index] ?? 0) * 0.55);
      expect(thickness).toBeLessThan(regular[index] ?? 0);
    }
  });

  test('la negrita más gruesa no cierra los huecos', () => {
    const regular = strokeThicknesses(weighted(400, '書', 'CNS1').pixels, 200);
    const black = strokeThicknesses(weighted(900, '書', 'CNS1').pixels, 200);
    expect(black.length).toBe(regular.length);
  });
});

describe('Nombres de fuentes CJK', () => {
  const serif = [
    'MS-PMincho',
    'YuMincho-Regular',
    'KozMinPro-Regular',
    'HeiseiMin-W3',
    'Ryumin-Light',
    'HiraMinProN-W3',
    'NSimSun',
    'STSong',
    'STFangsong',
    'STKaiti',
    'AdobeSongStd-Light',
    'MSung-Light',
    'PMingLiU',
    'DFKai-SB',
    'BatangChe',
    'Gungsuh',
    'HYSMyeongJo-Medium',
    'AppleMyungjo',
    'NanumMyeongjo',
    'NotoSerifCJKjp-Regular',
    'SourceHanSerifSC',
    'TimesNewRoman',
  ];
  const sans = [
    'MS-PGothic',
    'YuGothic',
    'KozGoPro-Medium',
    'HeiseiKakuGo-W5',
    'GothicBBB-Medium',
    'HiraKakuProN-W3',
    'Meiryo',
    'STHeiti',
    'DengXian',
    'MicrosoftJhengHei',
    'MHei-Medium',
    'Dotum',
    'MalgunGothic',
    'HYGoThic-Medium',
    'NanumGothic',
    'NotoSansCJKjp-Regular',
    'SourceHanSansCN',
  ];

  test.each(serif)('%s es una serif', (name) => {
    expect(cjkStyleFromNames([name])).toBe('serif');
  });

  test.each(sans)('%s es de palo seco', (name) => {
    expect(cjkStyleFromNames([name])).toBe('sans');
  });

  const native = [
    ['黑体', 'gbk', '\xba\xda\xcc\xe5', 'sans'],
    ['宋体', 'gbk', '\xcb\xce\xcc\xe5', 'serif'],
    ['仿宋', 'gbk', '\xb7\xc2\xcb\xce', 'serif'],
    ['微软雅黑', 'gbk', '\xce\xa2\xc8\xed\xd1\xc5\xba\xda', 'sans'],
    ['ＭＳ 明朝', 'shift_jis', '\x82\x6c\x82\x72\x20\x96\xbe\x92\xa9', 'serif'],
    ['ＭＳ ゴシック', 'shift_jis', '\x82\x6c\x82\x72\x20\x83\x53\x83\x56\x83\x62\x83\x4e', 'sans'],
    ['細明體', 'big5', '\xb2\xd3\xa9\xfa\xc5\xe9', 'serif'],
    ['바탕', 'euc_kr', '\xb9\xd9\xc5\xc1', 'serif'],
    ['돋움', 'euc_kr', '\xb5\xb8\xbf\xf2', 'sans'],
    ['宋体', 'utf-8', '\xe5\xae\x8b\xe4\xbd\x93', 'serif'],
  ] as const;

  test.each(native)('%s en bytes %s', (_text, _encoding, bytes, style) => {
    expect(cjkStyleFromNames([`${bytes},Bold`])).toBe(style);
  });

  test('un nombre Heiti en GBK manda sobre la bandera serif', () => {
    const named = draw({ name: '#BA#DA#CC#E5', ordering: 'GB1', text: '永', descriptor: SERIF });
    expect(named.pixels).toEqual(draw({ ordering: 'GB1', text: '永' }).pixels);
  });

  const wholeWords = [
    'MSung',
    'MSung-Regular',
    'ABCDEF+MSung,Italic',
    'Songti',
    'songti',
    'stsong',
    'mingliu',
    'AR-PL-UMing',
    'FZShuSong-Z01',
  ];
  const lookalikes = [
    'SamsungOne-Regular',
    'Samsung-Bold',
    'Samsung-Light',
    'Samsung-Medium',
    'ComingSoon',
    'Fleming',
    'Charming',
    'Kakuro',
    'MHeight',
  ];

  test.each(wholeWords)('%s es una serif por sus palabras', (name) => {
    expect(cjkStyleFromNames([name])).toBe('serif');
  });

  test.each(lookalikes)('%s no dice nada del estilo', (name) => {
    expect(cjkStyleFromNames([name])).toBeUndefined();
  });

  test('un nombre desmesurado no se parte entero en palabras', () => {
    expect(fontNameWords('Aa'.repeat(100_000)).length).toBeLessThanOrEqual(128);
  });

  test('un nombre que no dice nada deja decidir a la bandera', () => {
    expect(cjkStyleFromNames(['FuenteSinIncrustar', undefined])).toBeUndefined();
    expect(cjkStyleFromNames(['FuenteCJK', 'SimSun'])).toBe('serif');
  });
});

describe('Región por el nombre', () => {
  const byName = [
    ['NotoSerifCJKjp-Regular', 'Japan1'],
    ['SourceHanSerifJP-Regular', 'Japan1'],
    ['NotoSerifKR-Regular', 'Korea1'],
    ['SourceHanSerifKR-Bold', 'Korea1'],
    ['NotoSerifCJKsc-Regular', 'GB1'],
    ['SourceHanSerifCN-Regular', 'GB1'],
    ['NotoSerifTC-Regular', 'CNS1'],
    ['SourceHanSerifTW-Regular', 'CNS1'],
  ] as const;

  test.each(byName)('%s es de %s', (name, region) => {
    expect(regionFromName([name])).toBe(region);
  });

  const native = [
    ['ＭＳ 明朝', '\x82\x6c\x82\x72\x20\x96\xbe\x92\xa9', 'Japan1'],
    ['ゴシック', '\x83\x53\x83\x56\x83\x62\x83\x4e', 'Japan1'],
    ['바탕', '\xb9\xd9\xc5\xc1', 'Korea1'],
    ['돋움', '\xb5\xb8\xbf\xf2', 'Korea1'],
    ['宋体', '\xcb\xce\xcc\xe5', 'GB1'],
    ['黑体', '\xba\xda\xcc\xe5', 'GB1'],
    ['細明體', '\xb2\xd3\xa9\xfa\xc5\xe9', 'CNS1'],
  ] as const;

  test.each(native)('%s en sus bytes nativos es de la región %#', (_text, bytes, region) => {
    expect(regionFromName([`ABCDEF+${bytes},Bold`])).toBe(region);
  });

  test('方正黑体 es de SC aunque contenga 正黑', () => {
    expect(regionFromName(['\xb7\xbd\xd5\xfd\xba\xda\xcc\xe5'])).toBe('GB1');
  });

  test('微軟正黑體 es de TC', () => {
    expect(regionFromName([Buffer.from('微軟正黑體').toString('latin1')])).toBe('CNS1');
  });

  test('仿宋 no distingue la región', () => {
    expect(regionFromName(['\xb7\xc2\xcb\xce'])).toBeUndefined();
  });

  test.each(['NotoSerifCJKjp-Regular', '#82#6c#82#72#20#96#be#92#a9'])(
    'una Identity llamada %s dibuja el ideograma japonés',
    (name) => {
      const expected = draw({ ordering: 'Japan1', text: '直', descriptor: SERIF });
      expect(draw({ name, text: '直' }).pixels).toEqual(expected.pixels);
    },
  );
});

describe('Carga perezosa de las fuentes CJK', () => {
  async function loaded(text: string, descriptor = '', ordering = 'Japan1', name?: string) {
    const child = Bun.spawn(['bun', PROBE], {
      stdin: identityDocument({
        ordering,
        text,
        descriptor,
        ...(name === undefined ? {} : { name }),
      }),
      stdout: 'pipe',
    });
    const output = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    const ids: unknown = JSON.parse(output);
    if (!Array.isArray(ids)) throw new Error(`La sonda no devolvió una lista: ${output}`);
    return ids.filter((id): id is string => typeof id === 'string' && CJK_ASSET.test(id));
  }

  test('una página latina no lee ninguna fuente CJK', async () => {
    expect(await loaded('A', SERIF, 'Identity')).toEqual([]);
  });

  test('una página de palo seco no lee la serif', async () => {
    expect(await loaded('永')).toEqual(['NotoSansJP-Regular']);
  });

  test('la sans no se lee si la serif tiene todos los caracteres', async () => {
    expect(await loaded('永', SERIF)).toEqual(['NotoSerifJP-Regular']);
  });

  test('un carácter fuera del recorte lee además la sans', async () => {
    expect(await loaded('髙', SERIF)).toEqual(['NotoSerifJP-Regular', 'NotoSansJP-Regular']);
  });

  test('a una Identity con región por nombre no le lee la serif de otra región', async () => {
    expect(await loaded('们', '', 'Identity', 'MS-Mincho')).toEqual([
      'NotoSerifJP-Regular',
      'NotoSansJP-Regular',
      'NotoSansSC-Regular',
    ]);
    const named = draw({ name: 'MS-Mincho', text: '们' });
    expect(named.pixels).toEqual(draw({ ordering: 'GB1', text: '们' }).pixels);
  });

  test('sin región por nombre, la de los textos usa su serif', async () => {
    expect(await loaded('们', SERIF, 'Identity')).toEqual(['NotoSerifSC-Regular']);
  });
});
