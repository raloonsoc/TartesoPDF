import type { DrawTarget, StrokeStyle } from './draw-target.ts';
import { createBBoxPath, type FormBBox, formDeviceBounds } from './form-geometry.ts';
import { IDENTITY, invert, type Matrix, multiply } from './matrix.ts';
import type { Path } from './path.ts';

const MIN_EXACT_CLIP_SIDE = 2;
const MAX_OVERHANG_PX = 1 / 8;
const UNIT_SQUARE = Float64Array.of(0, 0, 1, 0, 1, 1, 0, 1);

type Overhang = {
  readonly x: number;
  readonly y: number;
};

type Overlap = 'inside' | 'outside' | 'partial';

export type FormClip = {
  readonly path: Path;
  readonly matrix: Matrix;
};

export function formClip(bbox: FormBBox, matrix: Matrix): FormClip {
  const whole = wholePixelBox(bbox, matrix);
  if (whole === undefined) return { path: createBBoxPath(bbox), matrix };
  return { path: createBBoxPath(whole), matrix: IDENTITY };
}

function wholePixelBox(bbox: FormBBox, matrix: Matrix): FormBBox | undefined {
  const bounds = formDeviceBounds(bbox, matrix);
  if (bounds === undefined) return undefined;
  const thinAcross = bounds.right - bounds.left < MIN_EXACT_CLIP_SIDE;
  const thinDown = bounds.bottom - bounds.top < MIN_EXACT_CLIP_SIDE;
  const upright = (matrix.b === 0 && matrix.c === 0) || (matrix.a === 0 && matrix.d === 0);
  if (!(thinAcross && thinDown) && !(upright && (thinAcross || thinDown))) return undefined;
  return {
    left: thinAcross ? Math.floor(bounds.left) : bounds.left,
    bottom: thinDown ? Math.floor(bounds.top) : bounds.top,
    right: thinAcross ? Math.ceil(bounds.right) : bounds.right,
    top: thinDown ? Math.ceil(bounds.bottom) : bounds.bottom,
  };
}

export function guardThinForm(target: DrawTarget, bbox: FormBBox, matrix: Matrix): DrawTarget {
  const { saveClip, restoreClip, clipPath, drawRepeatedGroup, paintShading } = target;
  if (saveClip === undefined || restoreClip === undefined || clipPath === undefined) return target;
  if (wholePixelBox(bbox, matrix) === undefined) return target;
  const inverse = invert(matrix);
  const overhang = {
    x: MAX_OVERHANG_PX / Math.hypot(matrix.a, matrix.b),
    y: MAX_OVERHANG_PX / Math.hypot(matrix.c, matrix.d),
  };
  const saved: boolean[] = [];
  let narrowed = false;
  const overlapOf = (points: Float64Array, placement: Matrix, spread = 0): Overlap =>
    inverse === undefined
      ? 'partial'
      : measureOverlap(bbox, overhang, points, multiply(placement, inverse), spread);
  const clipped = <Result>(draw: () => Result): Result => {
    if (narrowed) return draw();
    saveClip();
    try {
      clipPath(createBBoxPath(bbox), 'nonzero', matrix);
      return draw();
    } finally {
      restoreClip();
    }
  };
  const drawWithin = (overlap: Overlap, draw: () => void): void => {
    if (overlap === 'inside') draw();
    else if (overlap === 'partial') clipped(draw);
  };
  return {
    ...target,
    saveClip() {
      saved.push(narrowed);
      saveClip();
    },
    restoreClip() {
      narrowed = saved.pop() ?? false;
      restoreClip();
    },
    clipPath(path, rule, placement) {
      clipPath(path, rule, placement);
      if (overlapOf(path.points, placement) === 'inside') narrowed = true;
    },
    fillPath(path, rule, placement, color, paint, source) {
      drawWithin(overlapOf(path.points, placement), () => {
        target.fillPath(path, rule, placement, color, paint, source);
      });
    },
    strokePath(path, style, placement, color, paint, source) {
      const overlap =
        style.width > 0 ? overlapOf(path.points, placement, strokeReach(style)) : 'partial';
      drawWithin(overlap, () => {
        target.strokePath(path, style, placement, color, paint, source);
      });
    },
    showGlyphs(run) {
      clipped(() => {
        target.showGlyphs(run);
      });
    },
    drawImage(image, placement, paint, stencil) {
      drawWithin(overlapOf(UNIT_SQUARE, placement), () => {
        target.drawImage(image, placement, paint, stencil);
      });
    },
    ...(paintShading === undefined
      ? {}
      : {
          paintShading(source, paint) {
            clipped(() => {
              paintShading(source, paint);
            });
          },
        }),
    ...(drawRepeatedGroup === undefined
      ? {}
      : {
          drawRepeatedGroup(group, paint) {
            const corners = createBBoxPath(group.box).points;
            const draw = (): boolean => drawRepeatedGroup(group, paint);
            return overlapOf(corners, group.matrix) === 'inside' ? draw() : clipped(draw);
          },
        }),
  };
}

function strokeReach({ width, cap, join, miterLimit }: StrokeStyle): number {
  const corner = join === 'miter' ? Math.max(1, miterLimit) : 1;
  return (width / 2) * Math.max(corner, cap === 'square' ? Math.SQRT2 : 1);
}

function measureOverlap(
  { left, bottom, right, top }: FormBBox,
  overhang: Overhang,
  points: Float64Array,
  { a, b, c, d, e, f }: Matrix,
  spread: number,
): Overlap {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < points.length; index += 2) {
    const x = points[index] ?? Number.NaN;
    const y = points[index + 1] ?? Number.NaN;
    const across = a * x + c * y + e;
    const along = b * x + d * y + f;
    minX = Math.min(minX, across);
    minY = Math.min(minY, along);
    maxX = Math.max(maxX, across);
    maxY = Math.max(maxY, along);
  }
  const spreadX = spread * Math.hypot(a, c);
  const spreadY = spread * Math.hypot(b, d);
  if (
    minX - spreadX >= left - overhang.x &&
    maxX + spreadX <= right + overhang.x &&
    minY - spreadY >= bottom - overhang.y &&
    maxY + spreadY <= top + overhang.y
  ) {
    return 'inside';
  }
  const apart =
    maxX + spreadX <= left ||
    minX - spreadX >= right ||
    maxY + spreadY <= bottom ||
    minY - spreadY >= top;
  return apart ? 'outside' : 'partial';
}
