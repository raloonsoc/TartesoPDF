import type { CidCollection } from './cid-unicode.ts';
import { compactFontName } from './font-family.ts';
import { matchNativeName, type NativeWords } from './native-name.ts';

const DEFAULT_REGION: CidCollection = 'GB1';
const SCRIPT_PRECEDENCE: readonly CidCollection[] = ['Japan1', 'Korea1', 'CNS1'];
export const REGION_ORDER: readonly CidCollection[] = ['GB1', 'CNS1', 'Japan1', 'Korea1'];

const NAME_PREFIXES: readonly (readonly [CidCollection, readonly string[]])[] = [
  [
    'GB1',
    [
      'simsun',
      'nsimsun',
      'simhei',
      'fangsong',
      'kaiti',
      'dengxian',
      'microsoftyahei',
      'stsong',
      'stheiti',
      'stkaiti',
      'stfangsong',
      'notosanscjksc',
      'notosanssc',
      'sourcehansanssc',
      'notoserifcjksc',
      'notoserifsc',
      'sourcehanserifsc',
      'sourcehanserifcn',
    ],
  ],
  [
    'CNS1',
    [
      'mingliu',
      'pmingliu',
      'dfkaisb',
      'microsoftjhenghei',
      'msung',
      'mhei',
      'notosanscjktc',
      'notosanstc',
      'sourcehansanstc',
      'notoserifcjktc',
      'notoseriftc',
      'sourcehanseriftc',
      'sourcehanseriftw',
    ],
  ],
  [
    'Japan1',
    [
      'msmincho',
      'mspmincho',
      'msgothic',
      'mspgothic',
      'msuigothic',
      'meiryo',
      'yumincho',
      'yugothic',
      'heiseimin',
      'heiseikakugo',
      'kozmin',
      'kozgo',
      'hiragino',
      'ryumin',
      'gothicbbb',
      'notosanscjkjp',
      'notosansjp',
      'sourcehansansjp',
      'notoserifcjkjp',
      'notoserifjp',
      'sourcehanserifjp',
    ],
  ],
  [
    'Korea1',
    [
      'batang',
      'gulim',
      'dotum',
      'gungsuh',
      'malgungothic',
      'hysmyeongjo',
      'hygothic',
      'applesdgothic',
      'nanum',
      'notosanscjkkr',
      'notosanskr',
      'sourcehansanskr',
      'notoserifcjkkr',
      'notoserifkr',
      'sourcehanserifkr',
    ],
  ],
];

const NATIVE_NAMES: NativeWords<CidCollection> = [
  ['Japan1', ['明朝', 'ゴシック']],
  ['Korea1', ['바탕', '명조', '고딕', '돋움', '굴림', '궁서', '맑은']],
  ['CNS1', ['明體', '宋體', '黑體', '標楷', '正黑']],
  ['GB1', ['宋体', '黑体', '楷体', '雅黑', '等线']],
];

const SCRIPT_RANGES: readonly (readonly [CidCollection, number, number])[] = [
  ['Japan1', 0x3040, 0x30ff],
  ['Japan1', 0x31f0, 0x31ff],
  ['Japan1', 0xff66, 0xff9f],
  ['Korea1', 0x1100, 0x11ff],
  ['Korea1', 0x3130, 0x318f],
  ['Korea1', 0xac00, 0xd7ff],
  ['CNS1', 0x3100, 0x312f],
];

const CJK_RANGES: readonly (readonly [number, number])[] = [
  [0x1100, 0x11ff],
  [0x2460, 0x24ff],
  [0x2e80, 0x9fff],
  [0xa960, 0xa97f],
  [0xac00, 0xd7ff],
  [0xf900, 0xfaff],
  [0xfe10, 0xfe6f],
  [0xff00, 0xffef],
  [0x20000, 0x3ffff],
];

export function isCjkText(text: string): boolean {
  const codePoint = text.codePointAt(0);
  if (codePoint === undefined) return false;
  return CJK_RANGES.some(([start, end]) => codePoint >= start && codePoint <= end);
}

function regionFromPrefix(name: string): CidCollection | undefined {
  const compact = compactFontName(name);
  return NAME_PREFIXES.find(([, prefixes]) =>
    prefixes.some((prefix) => compact.startsWith(prefix)),
  )?.[0];
}

export function regionFromName(names: readonly (string | undefined)[]): CidCollection | undefined {
  for (const name of names) {
    if (name === undefined) continue;
    const region = matchNativeName(name, NATIVE_NAMES) ?? regionFromPrefix(name);
    if (region !== undefined) return region;
  }
  return undefined;
}

export function regionFromTexts(texts: Iterable<string>): CidCollection {
  const found = new Set<CidCollection>();
  for (const text of texts) {
    const codePoint = text.codePointAt(0);
    if (codePoint === undefined) continue;
    const range = SCRIPT_RANGES.find(([, start, end]) => codePoint >= start && codePoint <= end);
    if (range !== undefined) found.add(range[0]);
  }
  return SCRIPT_PRECEDENCE.find((region) => found.has(region)) ?? DEFAULT_REGION;
}
