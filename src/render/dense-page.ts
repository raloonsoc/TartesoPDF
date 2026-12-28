import type { SharedRenderState } from './raster-transparency.ts';

const DENSE_PAGE_PAINTS = 100_000;

export function countPaint(state: SharedRenderState): boolean {
  state.paints += 1;
  return state.paints > DENSE_PAGE_PAINTS;
}
