import type { Outline } from './outline.ts';

export type OutlineFont = {
  readonly unitsPerEm: number;
  readonly glyphCount: number;
  glyphForName(name: string): number | undefined;
  glyphForEncodingCode(code: number): number;
  encodingNameForCode(code: number): string | undefined;
  glyphName(glyph: number): string | undefined;
  advanceWidth(glyph: number): number;
  outline(glyph: number): Outline;
};
