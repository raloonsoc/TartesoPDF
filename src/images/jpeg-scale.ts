import { halvingsFor, MIN_REDUCED_PIXELS, type ScaleRequest } from './image-scale.ts';
import {
  BLOCK_SIDE,
  type BlockShape,
  coefficientBytes,
  fitsCoefficientLimit,
} from './jpeg-coefficients.ts';
import type { JpegFrame } from './jpeg-types.ts';

const MAX_HALVINGS = 3;

export type JpegScale = {
  readonly width: number;
  readonly height: number;
  readonly points: number;
  readonly shapes: readonly BlockShape[];
};

export function fullScale(frame: JpegFrame): JpegScale {
  return scaleBy(frame, 0);
}

export function chooseJpegScale(frame: JpegFrame, request: ScaleRequest | undefined): JpegScale {
  const full = fullScale(frame);
  if (request === undefined) return full;
  const halvings = halvingsFor(frame.width, frame.height, request, MAX_HALVINGS);
  if (halvings === 0) return full;
  const large = frame.width * frame.height >= (request.reduceFrom ?? MIN_REDUCED_PIXELS);
  if (!large && fitsCoefficientLimit(coefficientBytes(frame, full.shapes))) return full;
  return scaleBy(frame, halvings);
}

function scaleBy(frame: JpegFrame, halvings: number): JpegScale {
  const points = BLOCK_SIDE >> halvings;
  const factor = 2 ** halvings;
  return {
    width: Math.ceil(frame.width / factor),
    height: Math.ceil(frame.height / factor),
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
