import type { ImageExtent } from './image-extent.ts';
import {
  BLOCK_SIDE,
  type BlockShape,
  coefficientBytes,
  MAX_COEFFICIENT_BYTES,
} from './jpeg-coefficients.ts';
import type { JpegFrame } from './jpeg-types.ts';

export const MAX_HALVINGS = 3;

export type JpegScale = {
  readonly width: number;
  readonly height: number;
  readonly extent: ImageExtent | undefined;
  readonly points: number;
  readonly shapes: readonly BlockShape[];
};

export type JpegReduction = {
  readonly reducible?: boolean;
  readonly maxCoefficientBytes?: number | undefined;
};

export function fullScale(frame: JpegFrame): JpegScale {
  return scaleBy(frame, 0);
}

export function chooseJpegScale(frame: JpegFrame, reduction: JpegReduction): JpegScale {
  const limit = reduction.maxCoefficientBytes ?? MAX_COEFFICIENT_BYTES;
  let scale = fullScale(frame);
  if (reduction.reducible !== true) return scale;
  for (let halvings = 1; halvings <= MAX_HALVINGS; halvings++) {
    if (coefficientBytes(frame, scale.shapes) <= limit) break;
    scale = scaleBy(frame, halvings);
  }
  return scale;
}

export function averagedScale(frame: JpegFrame, halvings: number): JpegScale | undefined {
  if (!Number.isInteger(halvings) || halvings < 1 || halvings > MAX_HALVINGS) return undefined;
  const scale = scaleBy(frame, halvings);
  const factor = 2 ** halvings;
  const whole = frame.width % factor === 0 && frame.height % factor === 0;
  return whole ? { ...scale, extent: undefined } : scale;
}

function scaleBy(frame: JpegFrame, halvings: number): JpegScale {
  const points = BLOCK_SIDE >> halvings;
  const factor = 2 ** halvings;
  const width = frame.width / factor;
  const height = frame.height / factor;
  return {
    width: Math.ceil(width),
    height: Math.ceil(height),
    extent: halvings === 0 ? undefined : { left: 0, top: 0, width, height },
    points,
    shapes: frame.components.map((component) => ({
      pointsX: componentPoints(points, frame.maxH, component.h),
      pointsY: componentPoints(points, frame.maxV, component.v),
    })),
  };
}

function componentPoints(points: number, maximum: number, sampling: number): number {
  const ratio = maximum / sampling;
  if (!Number.isInteger(ratio) || (ratio & (ratio - 1)) !== 0) return points;
  return Math.min(BLOCK_SIDE, points * ratio);
}
