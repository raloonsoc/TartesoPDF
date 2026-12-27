export type TextFamily = 'sans' | 'serif' | 'mono';
export type Family = TextFamily | 'symbol' | 'dingbats' | 'pictographs';

const SUBSET_PREFIX = /^[A-Z]{6}\+/;
const NON_ALPHANUMERIC = /[^a-z0-9]/g;
const NAME_WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g;
const MAX_WORD_SPLIT_LENGTH = 128;
const NIMBUS_MEDI = /^nimbus.*medi(?!um)/;

const SYMBOL_NAMES: ReadonlySet<string> = new Set([
  'symbol',
  'symbolmt',
  'symbolps',
  'standardsymbols',
  'standardsymbolsl',
]);

const DINGBATS_NAMES: ReadonlySet<string> = new Set([
  'zapfdingbats',
  'zapfdingbatsitc',
  'zapfdingbatsmt',
  'dingbats',
]);

export type PictographFace = 'wingdings' | 'wingdings2' | 'wingdings3' | 'webdings' | 'marlett';

const PICTOGRAPH_FACES: readonly PictographFace[] = [
  'wingdings3',
  'wingdings2',
  'wingdings',
  'webdings',
  'marlett',
];
const STYLE_SUFFIX = /^(?:regular|bold|italic|oblique|mt|ps|identityh|identityv)*$/;

export function pictographFaceFor(name: string): PictographFace | undefined {
  const compact = compactFontName(name);
  return PICTOGRAPH_FACES.find(
    (face) => compact.startsWith(face) && STYLE_SUFFIX.test(compact.slice(face.length)),
  );
}

const FAMILY_PREFIXES: readonly (readonly [TextFamily, readonly string[]])[] = [
  [
    'mono',
    [
      'courier',
      'liberationmono',
      'nimbusmon',
      'consolas',
      'lucidaconsole',
      'lucidasanstypewriter',
      'lucidatypewriter',
      'dejavusansmono',
      'monaco',
      'menlo',
      'andalemono',
    ],
  ],
  [
    'sans',
    [
      'helvetica',
      'arial',
      'liberationsans',
      'nimbussan',
      'tahoma',
      'verdana',
      'calibri',
      'carlito',
      'segoe',
      'trebuchet',
      'lucidasans',
      'lucidagrande',
      'centurygothic',
      'comicsans',
      'franklingothic',
      'gillsans',
      'corbel',
      'candara',
      'aptos',
      'myriad',
      'frutiger',
      'univers',
      'opensans',
      'roboto',
      'dejavusans',
      'msgothic',
      'mspgothic',
      'msuigothic',
      'meiryo',
      'yugothic',
      'simhei',
      'microsoftyahei',
      'microsoftjhenghei',
      'gulim',
      'dotum',
      'malgungothic',
    ],
  ],
  [
    'serif',
    [
      'times',
      'liberationserif',
      'nimbusrom',
      'cambria',
      'georgia',
      'garamond',
      'bookantiqua',
      'palatino',
      'century',
      'bookman',
      'constantia',
      'lucidabright',
      'lucidafax',
      'minion',
      'dejavuserif',
      'msmincho',
      'mspmincho',
      'yumincho',
      'simsun',
      'nsimsun',
      'mingliu',
      'pmingliu',
      'batang',
    ],
  ],
];

export function compactFontName(name: string): string {
  return name.replace(SUBSET_PREFIX, '').toLowerCase().replace(NON_ALPHANUMERIC, '');
}

export function fontNameWords(name: string): string[] {
  const family = name.slice(0, MAX_WORD_SPLIT_LENGTH).replace(SUBSET_PREFIX, '');
  return (family.match(NAME_WORD) ?? []).map((word) => word.toLowerCase());
}

export function familyFromName(name: string): Family | undefined {
  const compact = compactFontName(name);
  if (SYMBOL_NAMES.has(compact)) return 'symbol';
  if (DINGBATS_NAMES.has(compact)) return 'dingbats';
  if (pictographFaceFor(name) !== undefined) return 'pictographs';
  for (const [family, prefixes] of FAMILY_PREFIXES) {
    if (prefixes.some((prefix) => compact.startsWith(prefix))) return family;
  }
  return undefined;
}

export function styleFromName(name: string): { readonly bold: boolean; readonly italic: boolean } {
  const lower = name.replace(SUBSET_PREFIX, '').toLowerCase();
  return {
    bold:
      lower.includes('bold') ||
      lower.includes('black') ||
      lower.includes('heavy') ||
      lower.includes('demi') ||
      NIMBUS_MEDI.test(compactFontName(name)),
    italic: lower.includes('ital') || lower.includes('obl'),
  };
}
