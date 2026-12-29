import type { ImageExtent } from '../images/image-extent.ts';
import type { Matrix } from './matrix.ts';
import type { Path } from './path.ts';
import type { TilingPattern } from './pattern.ts';
import type { Shading } from './shading.ts';
import type { PdfFont } from './simple-font.ts';

export type Color = {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
};

export type TransferTable = Uint8Array;

export type ShadingPaintSource = {
  readonly kind: 'shading';
  readonly shading: Shading;
  readonly matrix: Matrix;
  readonly allowBackground: boolean;
  readonly transfer?: TransferTable | undefined;
};

export type CellOpacity = { opaque: boolean };

export type TilingPaintSource = {
  readonly kind: 'tiling';
  readonly pattern: TilingPattern;
  readonly matrix: Matrix;
  readonly baseColor: Color | undefined;
  readonly transfer?: TransferTable | undefined;
  readonly enclosing?: CellOpacity | undefined;
};

export type PaintSource = ShadingPaintSource | TilingPaintSource;

export type FillRule = 'nonzero' | 'even-odd';

export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export type SoftMaskHandle = {
  readonly kind: 'soft-mask';
};

export type PaintState = {
  readonly alpha: number;
  readonly blendMode: BlendMode;
  readonly softMask: SoftMaskHandle | undefined;
};

export type DeviceBounds = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export type SoftMaskOptions = {
  readonly kind: 'alpha' | 'luminosity';
  readonly backdrop: Color;
  readonly bounds: DeviceBounds;
  readonly transfer: Float32Array | undefined;
};

export type TransparencyGroupRequest = {
  readonly bounds: DeviceBounds;
  readonly isolated: boolean;
  readonly knockout: boolean;
  readonly alpha: number;
  readonly blendMode: BlendMode;
  readonly softMask: SoftMaskHandle | undefined;
};

export type GroupBox = {
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly top: number;
};

export type RepeatableGroup = {
  readonly request: TransparencyGroupRequest;
  readonly form: object;
  readonly repeatedBytes: number;
  readonly box: GroupBox;
  readonly matrix: Matrix;
  readonly look: () => number | undefined;
};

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
  readonly fillAlpha: number;
  readonly strokeAlpha: number;
  readonly blendMode: BlendMode;
  readonly softMask: SoftMaskHandle | undefined;
  readonly separateGlyphObjects?: boolean;
  readonly fillSource?: PaintSource | undefined;
  readonly strokeSource?: PaintSource | undefined;
};

export type ImageFormat = 'rgb' | 'rgba-premultiplied' | 'stencil';

export type StencilPaint = {
  readonly color: Color;
  readonly source?: PaintSource | undefined;
};

export type ImagePlane = {
  readonly width: number;
  readonly height: number;
  readonly extent?: ImageExtent | undefined;
  readonly problem?: string | undefined;
  rows(): Iterator<Uint8Array>;
};

export type DrawImage = ImagePlane & {
  readonly format: ImageFormat;
  readonly coverage?: ImagePlane | undefined;
  readonly shownRows?: number | undefined;
  readonly oversized?: boolean | undefined;
  readonly averaged?: ((halvings: number) => DrawImage | undefined) | undefined;
};

export type DrawTarget = {
  fillPath(
    path: Path,
    rule: FillRule,
    matrix: Matrix,
    color: Color,
    paint?: PaintState,
    source?: PaintSource,
  ): void;
  strokePath(
    path: Path,
    style: StrokeStyle,
    matrix: Matrix,
    color: Color,
    paint?: PaintState,
    source?: PaintSource,
  ): void;
  showGlyphs(run: GlyphRun): void;
  drawImage(image: DrawImage, matrix: Matrix, paint?: PaintState, stencil?: StencilPaint): void;
  paintShading?(source: ShadingPaintSource, paint?: PaintState): void;
  clipPath?(path: Path, rule: FillRule, matrix: Matrix): void;
  saveClip?(): void;
  restoreClip?(): void;
  beginObject?(): void;
  endObject?(): void;
  suspendObject?(): () => void;
  beginTransparencyGroup?(request: TransparencyGroupRequest): void;
  endTransparencyGroup?(): void;
  drawRepeatedGroup?(
    group: RepeatableGroup,
    paint: (target: DrawTarget, matrix: Matrix) => boolean,
  ): boolean;
  setSoftMask?(
    paintMask: (target: DrawTarget) => void,
    options: SoftMaskOptions,
  ): SoftMaskHandle | undefined;
};
