import { type PageSpec, openPage, renderSpec } from './page-fixtures.ts';
import type { PdfFixture } from './pdf-builder.ts';

export const HELVETICA =
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
export const COURIER =
  '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>';
export const FONT_OBJECT = 90;
export const FIELD_RECT = '[10 10 90 30]';

export type FieldSpec = {
  readonly widget: string;
  readonly form?: string;
  readonly font?: string;
  readonly page?: string;
  readonly catalog?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

export function fieldPage(spec: FieldSpec): PageSpec {
  return {
    page: spec.page || '/Annots [10 0 R]',
    catalog:
      spec.catalog ??
      `/AcroForm << /Fields [10 0 R] /DR << /Font << /F ${FONT_OBJECT} 0 R >> >> ${spec.form ?? ''} >>`,
    objects: [
      [10, `<< /Type /Annot /Subtype /Widget ${spec.widget} >>`],
      [FONT_OBJECT, spec.font ?? COURIER],
      ...(spec.objects ?? []),
    ],
  };
}

export function textField(extra = '', value = '(AB)'): string {
  return `/FT /Tx /Rect ${FIELD_RECT} /DA (/F 10 Tf 0 g) /V ${value} ${extra}`;
}

export function glyphsOf(spec: FieldSpec) {
  return openPage(fieldPage(spec)).pageText(0).glyphs;
}

export function textOf(spec: FieldSpec): string {
  return glyphsOf(spec)
    .map((glyph) => glyph.text)
    .join('');
}

export function renderField(spec: FieldSpec) {
  return renderSpec(fieldPage(spec));
}
