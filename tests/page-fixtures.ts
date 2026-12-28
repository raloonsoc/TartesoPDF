import { type OpenOptions, openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const PAGE_SIDE = 100;
const CHANNELS = 4;
const encoder = new TextEncoder();

export const WHITE = [255, 255, 255] as const;
export const BLACK = [0, 0, 0] as const;
export const RED = [255, 0, 0] as const;
export const GREEN = [0, 255, 0] as const;
export const BLUE = [0, 0, 255] as const;

export type PageSpec = {
  readonly content?: string;
  readonly resources?: string;
  readonly page?: string;
  readonly catalog?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

export function stream(data: string, dictionary = ''): PdfFixture {
  return { dictionary, data: encoder.encode(data) };
}

export function form(data: string, extra = '/BBox [0 0 100 100]'): PdfFixture {
  return stream(data, `/Type /XObject /Subtype /Form ${extra}`);
}

export function pageBytes(spec: PageSpec): Uint8Array {
  const objects = new Map<number, PdfFixture>([
    [1, `<< /Type /Catalog /Pages 2 0 R ${spec.catalog ?? ''} >>`],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 ${PAGE_SIDE} ${PAGE_SIDE}] /Resources ${spec.resources ?? '<< >>'} /Contents 4 0 R ${spec.page ?? ''} >>`,
    ],
    [4, stream(spec.content ?? '')],
  ]);
  for (const [number, object] of spec.objects ?? []) objects.set(number, object);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

export function openPage(spec: PageSpec, options?: OpenOptions) {
  return openDocument(pageBytes(spec), options);
}

export function renderSpec(spec: PageSpec) {
  const result = openPage(spec).renderPage(0, PAGE_SIDE);
  const { surface } = result;
  const colorAt = (x: number, y: number): readonly number[] => {
    const index = ((surface.height - 1 - y) * surface.width + x) * CHANNELS;
    return [...surface.pixels.subarray(index, index + 3)];
  };
  return { colorAt, problems: result.problems, completion: result.completion };
}
