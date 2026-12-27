import type { DrawTarget } from './draw-target.ts';
import type { LoadedFont } from './font-cache.ts';
import { IDENTITY, type Matrix } from './matrix.ts';
import { type TextClipAccumulator, createTextClipAccumulator } from './text-clip.ts';

export const HORIZONTAL_SCALE_PERCENT = 100;
export const MAX_TEXT_RENDER_MODE = 7;

export type TextStateFields = {
  charSpacing: number;
  wordSpacing: number;
  horizontalScale: number;
  leading: number;
  font: LoadedFont | undefined;
  fontSize: number;
  rise: number;
  renderMode: number;
  textKnockout: boolean;
};

export function createTextStateFields(): TextStateFields {
  return {
    charSpacing: 0,
    wordSpacing: 0,
    horizontalScale: 1,
    leading: 0,
    font: undefined,
    fontSize: 0,
    rise: 0,
    renderMode: 0,
    textKnockout: true,
  };
}

export type TextObjectState = {
  matrix: Matrix;
  lineMatrix: Matrix;
  glyphCount: number;
  glyphLimitReported: boolean;
  clip: TextClipAccumulator;
  knockout: boolean;
  knockoutStarted: boolean;
};

export function createTextObjectState(): TextObjectState {
  return {
    matrix: IDENTITY,
    lineMatrix: IDENTITY,
    glyphCount: 0,
    glyphLimitReported: false,
    clip: createTextClipAccumulator(),
    knockout: false,
    knockoutStarted: false,
  };
}

export function endTextKnockout(textObject: TextObjectState, target: DrawTarget): void {
  if (!textObject.knockoutStarted) return;
  textObject.knockoutStarted = false;
  target.endObject?.();
}

export function translationMatrix(x: number, y: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, e: x, f: y };
}

export function isTextRenderMode(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= MAX_TEXT_RENDER_MODE;
}

export function renderModePaintsFill(mode: number): boolean {
  return mode === 0 || mode === 2 || mode === 4 || mode === 6;
}

export function renderModePaintsStroke(mode: number): boolean {
  return mode === 1 || mode === 2 || mode === 5 || mode === 6;
}

export function renderModeClips(mode: number): boolean {
  return mode >= 4 && mode <= MAX_TEXT_RENDER_MODE;
}
