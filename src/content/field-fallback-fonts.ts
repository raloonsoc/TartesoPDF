import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { pdfDictionary, pdfName } from './annotation-values.ts';

const MAX_UNICODE_PAGES = 512;
const PAGE_SIZE = 256;
const HEX_RADIX = 16;
const NAME_DIGITS = 4;
const BMP_END = 0xffff;
const CJK_RANGES: readonly (readonly [number, number])[] = [
  [0x2e80, 0x9fff],
  [0xac00, 0xd7af],
  [0xf900, 0xfaff],
  [0xff00, 0xffef],
];
const HANGUL_RANGE = [0xac00, 0xd7af] as const;

function standardFont(baseFont: string, encoding: PdfObject | undefined): PdfDictionary {
  return pdfDictionary([
    ['Type', pdfName('Font')],
    ['Subtype', pdfName('Type1')],
    ['BaseFont', pdfName(baseFont)],
    ...(encoding === undefined ? [] : [['Encoding', encoding] as const]),
  ]);
}

function cjkFont(encoding: string, ordering: string): PdfDictionary {
  const descendant = pdfDictionary([
    ['Type', pdfName('Font')],
    ['Subtype', pdfName('CIDFontType0')],
    ['BaseFont', pdfName('HeiseiKakuGo-W5')],
    [
      'CIDSystemInfo',
      pdfDictionary([
        ['Registry', { kind: 'string', bytes: new TextEncoder().encode('Adobe') }],
        ['Ordering', { kind: 'string', bytes: new TextEncoder().encode(ordering) }],
      ]),
    ],
  ]);
  return pdfDictionary([
    ['Type', pdfName('Font')],
    ['Subtype', pdfName('Type0')],
    ['BaseFont', pdfName('HeiseiKakuGo-W5')],
    ['Encoding', pdfName(encoding)],
    ['DescendantFonts', { kind: 'array', items: [descendant] }],
  ]);
}

const WIN_ANSI = pdfName('WinAnsiEncoding');
const LATIN = standardFont('Helvetica', WIN_ANSI);
const JAPANESE = cjkFont('UniJIS-UCS2-H', 'Japan1');
const KOREAN = cjkFont('UniKS-UCS2-H', 'Korea1');

const STANDARD_ALIASES: ReadonlyMap<string, string> = new Map([
  ['Helv', 'Helvetica'],
  ['HeBo', 'Helvetica-Bold'],
  ['HeOb', 'Helvetica-Oblique'],
  ['HeBO', 'Helvetica-BoldOblique'],
  ['TiRo', 'Times-Roman'],
  ['TiBo', 'Times-Bold'],
  ['TiIt', 'Times-Italic'],
  ['TiBI', 'Times-BoldItalic'],
  ['Cour', 'Courier'],
  ['CoBo', 'Courier-Bold'],
  ['CoOb', 'Courier-Oblique'],
  ['CoBO', 'Courier-BoldOblique'],
]);

const aliasFonts = new Map<string, PdfDictionary>();
const unicodePages = new Map<number, PdfDictionary>();

export const ZAPF_DINGBATS = standardFont('ZapfDingbats', undefined);

export function namedStandardFont(name: string | undefined): PdfDictionary {
  if (name === 'ZaDb') return ZAPF_DINGBATS;
  const baseFont = STANDARD_ALIASES.get(name ?? '');
  if (baseFont === undefined) return LATIN;
  const known = aliasFonts.get(baseFont);
  if (known !== undefined) return known;
  const font = standardFont(baseFont, WIN_ANSI);
  aliasFonts.set(baseFont, font);
  return font;
}

type FallbackCandidate = {
  readonly dictionary: PdfDictionary;
  readonly codeBytes: (codePoint: number) => readonly number[] | undefined;
};

export function fallbackCandidates(codePoint: number): readonly FallbackCandidate[] {
  const latin: FallbackCandidate = { dictionary: LATIN, codeBytes: () => undefined };
  const inside = ([start, end]: readonly [number, number]): boolean =>
    codePoint >= start && codePoint <= end;
  if (codePoint <= BMP_END && CJK_RANGES.some(inside)) {
    const dictionary = inside(HANGUL_RANGE) ? KOREAN : JAPANESE;
    const codeBytes = () => [Math.floor(codePoint / PAGE_SIZE), codePoint % PAGE_SIZE];
    return [latin, { dictionary, codeBytes }];
  }
  const page = unicodePage(Math.floor(codePoint / PAGE_SIZE));
  if (page === undefined) return [latin];
  return [latin, { dictionary: page, codeBytes: () => [codePoint % PAGE_SIZE] }];
}

function unicodePage(page: number): PdfDictionary | undefined {
  const known = unicodePages.get(page);
  if (known !== undefined) return known;
  if (unicodePages.size >= MAX_UNICODE_PAGES) return undefined;
  const names: PdfObject[] = [0];
  for (let code = 0; code < PAGE_SIZE; code += 1) {
    const hex = (page * PAGE_SIZE + code).toString(HEX_RADIX).toUpperCase();
    const prefix = page * PAGE_SIZE + code > BMP_END ? 'u' : 'uni';
    names.push(pdfName(`${prefix}${hex.padStart(NAME_DIGITS, '0')}`));
  }
  const differences = pdfDictionary([['Differences', { kind: 'array', items: names }]]);
  const font = standardFont('Helvetica', differences);
  unicodePages.set(page, font);
  return font;
}
