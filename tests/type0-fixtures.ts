import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const FONT_OBJECT_BASE = 20;
const FONT_OBJECT_STRIDE = 10;

export type StreamSpec = {
  readonly dictionary?: string;
  readonly data: string | Uint8Array;
};

export type Type0ProgramSpec =
  | { readonly entry: 'none' }
  | {
      readonly entry: 'FontFile2' | 'FontFile3';
      readonly bytes: Uint8Array;
      readonly subtype?: string;
      readonly dictionary?: string;
    };

export type Type0DescendantSpec = {
  readonly subtype?: 'CIDFontType2' | 'CIDFontType0';
  readonly program?: Type0ProgramSpec;
  readonly cidToGidMap?: 'Identity' | Uint8Array | StreamSpec;
  readonly cidFontExtra?: string;
  readonly descriptorExtra?: string;
  readonly omitDescriptor?: boolean;
  readonly ordering?: string;
};

export type Type0FontSpec = {
  readonly name?: string;
  readonly encoding: string | StreamSpec;
  readonly descendant: Type0DescendantSpec;
  readonly toUnicode?: string | Uint8Array | StreamSpec;
  readonly extraEntries?: string;
};

export type Type0PdfSpec = {
  readonly fonts: readonly Type0FontSpec[];
  readonly content: string | Uint8Array;
  readonly mediaBox?: string;
};

function toStreamFixture(value: string | Uint8Array | StreamSpec): {
  readonly dictionary: string;
  readonly data: Uint8Array;
} {
  if (typeof value === 'string') return { dictionary: '', data: encoder.encode(value) };
  if (value instanceof Uint8Array) return { dictionary: '', data: value };
  return {
    dictionary: value.dictionary ?? '',
    data: typeof value.data === 'string' ? encoder.encode(value.data) : value.data,
  };
}

function addFont(objects: Map<number, PdfFixture>, spec: Type0FontSpec, index: number): string {
  const base = FONT_OBJECT_BASE + index * FONT_OBJECT_STRIDE;
  const name = spec.name ?? `Type0Font${index + 1}`;
  const typeZeroParts: string[] = [
    '/Type /Font',
    '/Subtype /Type0',
    `/BaseFont /${name}`,
    `/DescendantFonts [${base + 1} 0 R]`,
  ];
  if (typeof spec.encoding === 'string') {
    typeZeroParts.push(`/Encoding /${spec.encoding}`);
  } else {
    const stream = toStreamFixture(spec.encoding);
    objects.set(base + 5, {
      dictionary: `/Type /CMap /CMapName /Embedded${index + 1} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> ${stream.dictionary}`,
      data: stream.data,
    });
    typeZeroParts.push(`/Encoding ${base + 5} 0 R`);
  }
  if (spec.toUnicode !== undefined) {
    const stream = toStreamFixture(spec.toUnicode);
    objects.set(base + 6, { dictionary: stream.dictionary, data: stream.data });
    typeZeroParts.push(`/ToUnicode ${base + 6} 0 R`);
  }
  if (spec.extraEntries !== undefined) typeZeroParts.push(spec.extraEntries);

  const descendant = spec.descendant;
  const subtype = descendant.subtype ?? 'CIDFontType2';
  const descendantParts: string[] = [
    '/Type /Font',
    `/Subtype /${subtype}`,
    `/BaseFont /${name}-CID`,
    `/CIDSystemInfo << /Registry (Adobe) /Ordering (${descendant.ordering ?? 'Identity'}) /Supplement 0 >>`,
  ];
  if (descendant.omitDescriptor !== true) {
    const descriptorParts: string[] = ['/Type /FontDescriptor', `/FontName /${name}`, '/Flags 4'];
    const program = descendant.program;
    if (program !== undefined && program.entry !== 'none') {
      const programStream = toStreamFixture({
        dictionary:
          program.dictionary ??
          (program.subtype !== undefined ? `/Subtype /${program.subtype}` : ''),
        data: program.bytes,
      });
      objects.set(base + 3, programStream);
      descriptorParts.push(`/${program.entry} ${base + 3} 0 R`);
    }
    if (descendant.descriptorExtra !== undefined) {
      descriptorParts.push(descendant.descriptorExtra);
    }
    objects.set(base + 2, `<< ${descriptorParts.join(' ')} >>`);
    descendantParts.push(`/FontDescriptor ${base + 2} 0 R`);
  }
  if (descendant.cidToGidMap !== undefined) {
    if (descendant.cidToGidMap === 'Identity') {
      descendantParts.push('/CIDToGIDMap /Identity');
    } else {
      const stream = toStreamFixture(descendant.cidToGidMap);
      objects.set(base + 7, { dictionary: stream.dictionary, data: stream.data });
      descendantParts.push(`/CIDToGIDMap ${base + 7} 0 R`);
    }
  }
  if (descendant.cidFontExtra !== undefined) descendantParts.push(descendant.cidFontExtra);
  objects.set(base + 1, `<< ${descendantParts.join(' ')} >>`);
  objects.set(base, `<< ${typeZeroParts.join(' ')} >>`);
  return `/F${index + 1} ${base} 0 R`;
}

export function buildType0Pdf(spec: Type0PdfSpec): Uint8Array {
  const objects = new Map<number, PdfFixture>();
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  objects.set(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  const fontResources = spec.fonts.map((font, index) => addFont(objects, font, index));
  objects.set(
    3,
    `<< /Type /Page /MediaBox ${spec.mediaBox ?? '[0 0 300 400]'} /Resources << /Font << ${fontResources.join(' ')} >> >> /Contents 4 0 R >>`,
  );
  objects.set(4, {
    dictionary: '',
    data: typeof spec.content === 'string' ? encoder.encode(spec.content) : spec.content,
  });
  return buildClassicPdf(objects, '/Root 1 0 R');
}
