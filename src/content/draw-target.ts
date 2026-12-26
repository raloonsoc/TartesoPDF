import type { Matrix } from './matrix.ts';
import type { Path } from './path.ts';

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

export type DrawTarget = {
  fillPath(path: Path, rule: FillRule, matrix: Matrix, color: Color): void;
  strokePath(path: Path, style: StrokeStyle, matrix: Matrix, color: Color): void;
};
