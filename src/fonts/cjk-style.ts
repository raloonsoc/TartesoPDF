import { compactFontName, familyFromName } from './font-family.ts';

export type CjkStyle = 'sans' | 'serif';

const STYLE_WORDS: readonly (readonly [CjkStyle, readonly string[]])[] = [
  [
    'sans',
    [
      'sans',
      'gothic',
      'kaku',
      'kozgo',
      'hiramaru',
      'heiti',
      'simhei',
      'yahei',
      'jhenghei',
      'zenhei',
      'mhei',
      'gulim',
      'dotum',
      'malgun',
      'meiryo',
      'dengxian',
    ],
  ],
  [
    'serif',
    [
      'serif',
      'mincho',
      'heiseimin',
      'kozmin',
      'hiramin',
      'ryumin',
      'ming',
      'song',
      'msunglight',
      'msungmedium',
      'msungbold',
      'msungstd',
      'simsun',
      'batang',
      'gungsuh',
      'myungjo',
      'myeongjo',
      'kaiti',
      'kaishu',
      'dfkai',
      'simkai',
      'simfang',
    ],
  ],
];

const NATIVE_WORDS: readonly (readonly [CjkStyle, readonly string[]])[] = [
  ['sans', ['黑', '黒', '等线', '等線', 'ゴシック', '고딕', '돋움', '굴림', '맑은']],
  ['serif', ['宋', '明朝', '明體', '明体', '楷', '바탕', '명조', '궁서']],
];

const NATIVE_ENCODINGS = ['utf-8', 'gbk', 'shift_jis', 'big5', 'euc-kr'] as const;
const NON_ASCII = /[\u0080-\u00ff]/;
const MAX_NATIVE_NAME_LENGTH = 128;

function styleIn(
  text: string,
  table: readonly (readonly [CjkStyle, readonly string[]])[],
): CjkStyle | undefined {
  return table.find(([, words]) => words.some((word) => text.includes(word)))?.[0];
}

function styleFromNativeName(name: string): CjkStyle | undefined {
  if (name.length > MAX_NATIVE_NAME_LENGTH || !NON_ASCII.test(name)) return undefined;
  const bytes = Uint8Array.from(name, (character) => character.charCodeAt(0));
  for (const encoding of NATIVE_ENCODINGS) {
    const style = styleIn(new TextDecoder(encoding).decode(bytes), NATIVE_WORDS);
    if (style !== undefined) return style;
  }
  return undefined;
}

function styleFromName(name: string): CjkStyle | undefined {
  const style = styleFromNativeName(name) ?? styleIn(compactFontName(name), STYLE_WORDS);
  if (style !== undefined) return style;
  const family = familyFromName(name);
  return family === 'sans' || family === 'serif' ? family : undefined;
}

export function cjkStyleFromNames(names: readonly (string | undefined)[]): CjkStyle | undefined {
  for (const name of names) {
    const style = name === undefined ? undefined : styleFromName(name);
    if (style !== undefined) return style;
  }
  return undefined;
}
