import type { Matrix } from '../content/matrix.ts';
import type { Rectangle, Rotation } from '../cos/page-attributes.ts';

export type PageGeometry = {
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly widthPixels: number;
  readonly heightPixels: number;
  readonly matrix: Matrix;
  readonly cropBox: Rectangle;
  readonly rotation: Rotation;
  readonly userUnit: number;
};

const QUARTER_TURN = 90;
const HALF_TURN = 180;
const THREE_QUARTER_TURN = 270;
const MIN_PIXELS = 1;
const ROUNDING_OFFSET = 0.5;

export function computePageGeometry(
  cropBox: Rectangle,
  rotation: Rotation,
  userUnit: number,
  longSidePixels: number,
): PageGeometry {
  const boxWidth = cropBox.right - cropBox.left;
  const boxHeight = cropBox.top - cropBox.bottom;
  const swapsAxes = rotation === QUARTER_TURN || rotation === THREE_QUARTER_TURN;
  const widthPoints = (swapsAxes ? boxHeight : boxWidth) * userUnit;
  const heightPoints = (swapsAxes ? boxWidth : boxHeight) * userUnit;
  const size = pixelSize(widthPoints, heightPoints, longSidePixels);
  return {
    widthPoints,
    heightPoints,
    widthPixels: size.width,
    heightPixels: size.height,
    matrix: pixelMatrix(cropBox, rotation, boxWidth, boxHeight, size.width, size.height),
    cropBox,
    rotation,
    userUnit,
  };
}

function pixelSize(
  widthPoints: number,
  heightPoints: number,
  longSidePixels: number,
): { readonly width: number; readonly height: number } {
  const longSide = Math.max(MIN_PIXELS, longSidePixels);
  if (widthPoints >= heightPoints) {
    return {
      width: longSide,
      height: Math.max(
        MIN_PIXELS,
        Math.floor((longSide * heightPoints) / widthPoints + ROUNDING_OFFSET),
      ),
    };
  }
  return {
    width: Math.max(
      MIN_PIXELS,
      Math.floor((longSide * widthPoints) / heightPoints + ROUNDING_OFFSET),
    ),
    height: longSide,
  };
}

function pixelMatrix(
  cropBox: Rectangle,
  rotation: Rotation,
  boxWidth: number,
  boxHeight: number,
  widthPixels: number,
  heightPixels: number,
): Matrix {
  switch (rotation) {
    case 0: {
      const scaleX = widthPixels / boxWidth;
      const scaleY = heightPixels / boxHeight;
      return {
        a: scaleX,
        b: 0,
        c: 0,
        d: negate(scaleY),
        e: negate(cropBox.left * scaleX),
        f: cropBox.top * scaleY,
      };
    }
    case QUARTER_TURN: {
      const scaleX = widthPixels / boxHeight;
      const scaleY = heightPixels / boxWidth;
      return {
        a: 0,
        b: scaleY,
        c: scaleX,
        d: 0,
        e: negate(cropBox.bottom * scaleX),
        f: negate(cropBox.left * scaleY),
      };
    }
    case HALF_TURN: {
      const scaleX = widthPixels / boxWidth;
      const scaleY = heightPixels / boxHeight;
      return {
        a: negate(scaleX),
        b: 0,
        c: 0,
        d: scaleY,
        e: cropBox.right * scaleX,
        f: negate(cropBox.bottom * scaleY),
      };
    }
    case THREE_QUARTER_TURN: {
      const scaleX = widthPixels / boxHeight;
      const scaleY = heightPixels / boxWidth;
      return {
        a: 0,
        b: negate(scaleY),
        c: negate(scaleX),
        d: 0,
        e: cropBox.top * scaleX,
        f: cropBox.right * scaleY,
      };
    }
  }
}

function negate(value: number): number {
  return value === 0 ? 0 : -value;
}
