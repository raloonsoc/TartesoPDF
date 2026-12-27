import type { Matrix } from './matrix.ts';
import type { Path } from './path.ts';
import type { PdfFont } from './simple-font.ts';

export type Color = {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
};

export type FillRule = 'nonzero' | 'even-odd';

export type StrokeStyle = {
  readonly width: number;
  readonly cap: 'butt' | 'round' | 'square';
  readonly join: 'miter' | 'round' | 'bevel';
  readonly miterLimit: number;
  readonly dash: { readonly lengths: readonly number[]; readonly phase: number };
};

export type GlyphRun = {
  readonly font: PdfFont;
  readonly codes: Uint32Array;
  readonly codeLengths: Uint8Array;
  readonly offsets: Float64Array;
  readonly yOffsets: Float64Array;
  readonly vertical: boolean;
  readonly fontSize: number;
  readonly horizontalScale: number;
  readonly rise: number;
  readonly textMatrix: Matrix;
  readonly matrix: Matrix;
  readonly fill: Color | undefined;
  readonly stroke: { readonly color: Color; readonly style: StrokeStyle } | undefined;
};

export type ImageFormat = 'rgb' | 'rgba-premultiplied';

export type DrawImage = {
  readonly width: number;
  readonly height: number;
  readonly format: ImageFormat;
  rows(): Iterator<Uint8Array>;
};

export type DrawTarget = {
  fillPath(path: Path, rule: FillRule, matrix: Matrix, color: Color): void;
  strokePath(path: Path, style: StrokeStyle, matrix: Matrix, color: Color): void;
  showGlyphs(run: GlyphRun): void;
  drawImage(image: DrawImage, matrix: Matrix): void;
  clipPath?(path: Path, rule: FillRule, matrix: Matrix): void;
  saveClip?(): void;
  restoreClip?(): void;
};
