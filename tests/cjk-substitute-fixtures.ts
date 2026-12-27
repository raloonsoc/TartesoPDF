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

export type FontOptions = {
  readonly name?: string;
  readonly text: string;
  readonly ordering?: string;
  readonly descriptor?: string;
  readonly vertical?: boolean;
};

export function identityFont(options: FontOptions): Type0FontSpec {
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

export function identityDocument(options: FontOptions): Uint8Array {
  return documentFor(identityFont(options), 1);
}

function documentFor(font: Type0FontSpec, code: number): Uint8Array {
  const origin = font.encoding === 'Identity-V' ? '100 175' : '25 50';
  const hex = code.toString(16).padStart(4, '0');
  return buildType0Pdf({
    fonts: [font],
    content: `BT /F1 ${SIZE} Tf ${origin} Td <${hex}> Tj ET`,
    mediaBox: `[0 0 ${PAGE} ${PAGE}]`,
  });
}

export function render(font: Type0FontSpec, code = 1) {
  const document = openDocument(documentFor(font, code));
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

export function draw(options: FontOptions) {
  return render(identityFont(options));
}

export function collectionPixels(ordering: string, text: string) {
  return draw({ ordering, text }).pixels;
}
