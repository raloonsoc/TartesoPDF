import { CosDocument } from '../src/cos/document.ts';
import type { Page } from '../src/cos/page-tree.ts';
import { readPages } from './page-list.ts';
import type { ContentReport } from '../src/content/interpreter.ts';
import { interpretPage } from '../src/content/interpreter.ts';
import type { DrawTarget } from '../src/content/draw-target.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import {
  buildTrueTypeFont,
  type TestCmap,
  type TestGlyph,
  type TestPost,
} from './truetype-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const FONT_OBJECT_BASE = 100;
const FONT_OBJECT_STRIDE = 10;

export const EMPTY_GLYPH: TestGlyph = { kind: 'empty' };

export const SQUARE_GLYPH: TestGlyph = {
  kind: 'simple',
  contours: [
    [
      { x: 0, y: 0 },
      { x: 500, y: 0 },
      { x: 500, y: 500 },
      { x: 0, y: 500 },
    ],
  ],
};

export const TRIANGLE_GLYPH: TestGlyph = {
  kind: 'simple',
  contours: [
    [
      { x: 0, y: 0 },
      { x: 500, y: 0 },
      { x: 250, y: 500 },
    ],
  ],
};

export const BAR_GLYPH: TestGlyph = {
  kind: 'simple',
  contours: [
    [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 500 },
      { x: 0, y: 500 },
    ],
  ],
};

export type StreamFixture = {
  readonly dictionary: string;
  readonly data: Uint8Array;
};

export type ProgramEntry = 'FontFile2' | 'FontFile' | 'FontFile3' | 'none';

export type EmbeddedFontSpec = {
  readonly name?: string;
  readonly subtype?: string;
  readonly flags?: number;
  readonly glyphs?: readonly TestGlyph[];
  readonly unitsPerEm?: number;
  readonly advances?: readonly number[];
  readonly cmaps?: readonly TestCmap[];
  readonly post?: TestPost;
  readonly programBytes?: Uint8Array;
  readonly programDictionary?: string;
  readonly programEntry?: ProgramEntry;
  readonly encoding?: string | null;
  readonly firstChar?: number;
  readonly lastChar?: number;
  readonly defaultWidth?: number;
  readonly widths?: Readonly<Record<number, number>>;
  readonly missingWidth?: number;
  readonly omitWidths?: boolean;
  readonly omitDescriptor?: boolean;
  readonly descriptorFontName?: string;
  readonly fontWeight?: number;
  readonly italicAngle?: number;
  readonly descriptorExtra?: string;
  readonly toUnicode?: string | Uint8Array | StreamFixture;
  readonly extraEntries?: string;
};

export type TextPdfSpec = {
  readonly fonts: readonly EmbeddedFontSpec[];
  readonly content: string | Uint8Array;
  readonly contentDictionary?: string;
  readonly mediaBox?: string;
  readonly pageExtra?: string;
  readonly resourcesExtra?: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
  readonly finish?: (objects: Map<number, PdfFixture>) => Uint8Array;
};

export function fontObjectNumber(index: number): number {
  return FONT_OBJECT_BASE + index * FONT_OBJECT_STRIDE;
}

function toStreamFixture(value: string | Uint8Array | StreamFixture): StreamFixture {
  if (typeof value === 'string') return { dictionary: '', data: encoder.encode(value) };
  if (value instanceof Uint8Array) return { dictionary: '', data: value };
  return value;
}

function defaultProgramEntry(spec: EmbeddedFontSpec, subtype: string): ProgramEntry | undefined {
  if (spec.programEntry === 'none') return undefined;
  if (spec.programEntry !== undefined) return spec.programEntry;
  if (subtype === 'TrueType') return 'FontFile2';
  return undefined;
}

function programBytesFor(spec: EmbeddedFontSpec, entry: ProgramEntry): Uint8Array {
  if (spec.programBytes !== undefined) return spec.programBytes;
  if (entry !== 'FontFile2') return Uint8Array.of(0, 1, 0, 0);
  return buildTrueTypeFont({
    glyphs: spec.glyphs ?? [],
    ...(spec.unitsPerEm !== undefined ? { unitsPerEm: spec.unitsPerEm } : {}),
    ...(spec.advances !== undefined ? { advances: spec.advances } : {}),
    ...(spec.cmaps !== undefined ? { cmaps: spec.cmaps } : {}),
    ...(spec.post !== undefined ? { post: spec.post } : {}),
  });
}

function buildWidths(spec: EmbeddedFontSpec): string | undefined {
  if (spec.omitWidths === true) return undefined;
  const firstChar = spec.firstChar ?? 32;
  const lastChar = spec.lastChar ?? 255;
  if (lastChar < firstChar) return `/FirstChar ${firstChar} /LastChar ${firstChar - 1} /Widths []`;
  const values: number[] = [];
  for (let code = firstChar; code <= lastChar; code++) {
    values.push(spec.widths?.[code] ?? spec.defaultWidth ?? 500);
  }
  return `/FirstChar ${firstChar} /LastChar ${lastChar} /Widths [${values.join(' ')}]`;
}

function addFontObjects(
  objects: Map<number, PdfFixture>,
  spec: EmbeddedFontSpec,
  index: number,
): string {
  const base = fontObjectNumber(index);
  const name = spec.name ?? `TestFont${index + 1}`;
  const subtype = spec.subtype ?? 'TrueType';
  if (subtype === 'Type0') {
    objects.set(
      base,
      `<< /Type /Font /Subtype /Type0 /BaseFont /${name} ${spec.extraEntries ?? ''} >>`,
    );
    return `/F${index + 1} ${base} 0 R`;
  }
  const parts: string[] = [`/Type /Font /Subtype /${subtype} /BaseFont /${name}`];
  if (spec.encoding !== undefined && spec.encoding !== null) {
    parts.push(`/Encoding ${spec.encoding}`);
  }
  const widths = buildWidths(spec);
  if (widths !== undefined) parts.push(widths);
  const entry = spec.omitDescriptor === true ? undefined : defaultProgramEntry(spec, subtype);
  if (spec.omitDescriptor !== true) {
    const descriptorParts: string[] = [
      '/Type /FontDescriptor',
      `/FontName /${spec.descriptorFontName ?? name}`,
      `/Flags ${spec.flags ?? 32}`,
    ];
    if (spec.fontWeight !== undefined) descriptorParts.push(`/FontWeight ${spec.fontWeight}`);
    if (spec.italicAngle !== undefined) descriptorParts.push(`/ItalicAngle ${spec.italicAngle}`);
    if (spec.missingWidth !== undefined) descriptorParts.push(`/MissingWidth ${spec.missingWidth}`);
    if (spec.descriptorExtra !== undefined) descriptorParts.push(spec.descriptorExtra);
    if (entry !== undefined) {
      const fileObject = base + 2;
      objects.set(fileObject, {
        dictionary: spec.programDictionary ?? '',
        data: programBytesFor(spec, entry),
      });
      descriptorParts.push(`/${entry} ${fileObject} 0 R`);
    }
    objects.set(base + 1, `<< ${descriptorParts.join(' ')} >>`);
    parts.push(`/FontDescriptor ${base + 1} 0 R`);
  }
  if (spec.toUnicode !== undefined) {
    const toUnicodeObject = base + 3;
    const stream = toStreamFixture(spec.toUnicode);
    objects.set(toUnicodeObject, { dictionary: stream.dictionary, data: stream.data });
    parts.push(`/ToUnicode ${toUnicodeObject} 0 R`);
  }
  if (spec.extraEntries !== undefined) parts.push(spec.extraEntries);
  objects.set(base, `<< ${parts.join(' ')} >>`);
  return `/F${index + 1} ${base} 0 R`;
}

export function buildTextPdf(spec: TextPdfSpec): Uint8Array {
  const objects = new Map<number, PdfFixture>();
  objects.set(1, CATALOG);
  objects.set(2, '<< /Type /Pages /Kids [3 0 R] >>');
  const fontResources: string[] = [];
  for (let index = 0; index < spec.fonts.length; index++) {
    const fontSpec = spec.fonts[index];
    if (fontSpec === undefined) continue;
    fontResources.push(addFontObjects(objects, fontSpec, index));
  }
  const resourcesFont = fontResources.length > 0 ? `/Font << ${fontResources.join(' ')} >>` : '';
  const resources = `<< ${resourcesFont} ${spec.resourcesExtra ?? ''} >>`;
  objects.set(
    3,
    `<< /Type /Page /MediaBox ${spec.mediaBox ?? '[0 0 300 400]'} /Resources ${resources} /Contents 4 0 R ${spec.pageExtra ?? ''} >>`,
  );
  const contentDictionary = spec.contentDictionary ?? '';
  objects.set(4, {
    dictionary: contentDictionary,
    data: typeof spec.content === 'string' ? encoder.encode(spec.content) : spec.content,
  });
  for (const [number, object] of spec.extraObjects ?? []) objects.set(number, object);
  return spec.finish === undefined ? buildClassicPdf(objects, '/Root 1 0 R') : spec.finish(objects);
}

const DENSE_FONT: EmbeddedFontSpec = {
  name: 'DenseTextFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, TRIANGLE_GLYPH, BAR_GLYPH],
  advances: [500, 900, 800, 700],
  cmaps: [
    {
      platform: 3,
      encoding: 1,
      format: 4,
      mappings: [
        [0x41, 1],
        [0x42, 2],
        [0x43, 3],
      ],
    },
  ],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 32: 250, 65: 500, 66: 300, 67: 200 },
};

export function buildDenseTextPdf(): Uint8Array {
  const parts = ['BT /F1 1 Tf'];
  let remaining = 49_991;
  while (remaining > 0) {
    const count = Math.min(200, remaining);
    parts.push(`1 0 0 1 1 1 Tm (${'a'.repeat(count)}) Tj`);
    remaining -= count;
  }
  parts.push('1 0 0 1 20 240 Tm /F1 14 Tf (hola mundo) Tj ET');
  return buildTextPdf({
    fonts: [DENSE_FONT],
    content: parts.join('\n'),
    mediaBox: '[0 0 300 400]',
  });
}

export function openTextPage(bytes: Uint8Array): {
  readonly document: CosDocument;
  readonly page: Page;
} {
  const document = CosDocument.open(bytes);
  const [page] = readPages(document);
  if (page === undefined || page.kind !== 'page') {
    throw new Error('Se esperaba una página válida en la prueba');
  }
  return { document, page };
}

export function interpretTextPdf(
  bytes: Uint8Array,
  target: DrawTarget,
): { readonly document: CosDocument; readonly page: Page; readonly report: ContentReport } {
  const { document, page } = openTextPage(bytes);
  const report = interpretPage(document, page, IDENTITY, target);
  return { document, page, report };
}
