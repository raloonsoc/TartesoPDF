import { compactFontName, familyFromName, fontNameWords } from './font-family.ts';
import { matchNativeName, type NativeWords } from './native-name.ts';

export type CjkStyle = 'sans' | 'serif';

type StyleWords = {
  readonly style: CjkStyle;
  readonly anywhere: readonly string[];
  readonly wholeWords: readonly string[];
};

const STYLE_WORDS: readonly StyleWords[] = [
  {
    style: 'sans',
    anywhere: [
      'sans',
      'gothic',
      'kozgo',
      'hiramaru',
      'heiti',
      'simhei',
      'yahei',
      'jhenghei',
      'zenhei',
      'gulim',
      'dotum',
      'malgun',
      'meiryo',
      'dengxian',
    ],
    wholeWords: ['kaku', 'mhei'],
  },
  {
    style: 'serif',
    anywhere: [
      'serif',
      'mincho',
      'heiseimin',
      'kozmin',
      'hiramin',
      'ryumin',
      'simsun',
      'mingliu',
      'fangsong',
      'gungsuh',
      'myungjo',
      'myeongjo',
      'kaiti',
      'kaishu',
      'dfkai',
      'simkai',
      'simfang',
    ],
    wholeWords: ['ming', 'mingti', 'song', 'songti', 'stsong', 'msung', 'batang', 'batangche'],
  },
];

const NATIVE_WORDS: NativeWords<CjkStyle> = [
  ['sans', ['黑', '黒', '等线', '等線', 'ゴシック', '고딕', '돋움', '굴림', '맑은']],
  ['serif', ['宋', '明朝', '明體', '明体', '楷', '바탕', '명조', '궁서']],
];

function spellsWord(parts: readonly string[], word: string): boolean {
  return parts.some((_, start) => {
    let run = '';
    for (let end = start; end < parts.length && run.length < word.length; end++) run += parts[end];
    return run === word;
  });
}

function styleFromWords(name: string): CjkStyle | undefined {
  const compact = compactFontName(name);
  const parts = fontNameWords(name);
  return STYLE_WORDS.find(
    ({ anywhere, wholeWords }) =>
      anywhere.some((word) => compact.includes(word)) ||
      wholeWords.some((word) => spellsWord(parts, word)),
  )?.style;
}

function styleFromName(name: string): CjkStyle | undefined {
  const style = matchNativeName(name, NATIVE_WORDS) ?? styleFromWords(name);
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
