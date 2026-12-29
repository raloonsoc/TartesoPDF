import { cutToBox, hasCurves } from './box-cut.ts';
import type { DrawTarget, StrokeStyle } from './draw-target.ts';
import { createBBoxPath, type FormBBox, formDeviceBounds } from './form-geometry.ts';
import { IDENTITY, invert, type Matrix, multiply } from './matrix.ts';
import { type Path, PathVerb } from './path.ts';

const MIN_EXACT_CLIP_SIDE = 2;
const MAX_GROUP_OVERHANG_PX = 1 / 8;
const MAX_CURVE_PX = 64;
const MAX_CUT_POINTS = 4096;
const POINT_WORK = 8;
const EDGE_TOLERANCE = 1e-6;
const NO_OVERHANG: Overhang = { x: 0, y: 0 };
const SEGMENT = [PathVerb.move, PathVerb.line] as const;

type Overhang = {
  readonly x: number;
  readonly y: number;
};

type Placed = 'inside' | 'outside' | 'partial';

type Extent = {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
};

type ClipPath = NonNullable<DrawTarget['clipPath']>;

const coarseClips = new WeakMap<DrawTarget, ClipPath>();

export function clipToForm(
  target: DrawTarget,
  bbox: FormBBox,
  matrix: Matrix,
  charge: (units: number) => void,
): DrawTarget {
  const whole = wholePixelBox(bbox, matrix);
  const guarded = whole === undefined ? undefined : guardThinForm(target, bbox, matrix, charge);
  if (whole === undefined || guarded === undefined) {
    target.clipPath?.(createBBoxPath(bbox), 'nonzero', matrix);
    return target;
  }
  const clip = coarseClips.get(target) ?? target.clipPath;
  clip?.(createBBoxPath(whole), 'nonzero', IDENTITY);
  return guarded;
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

function guardThinForm(
  target: DrawTarget,
  bbox: FormBBox,
  matrix: Matrix,
  charge: (units: number) => void,
): DrawTarget | undefined {
  const { saveClip, restoreClip, clipPath, drawRepeatedGroup, paintShading } = target;
  if (saveClip === undefined || restoreClip === undefined || clipPath === undefined)
    return undefined;
  const inverse = invert(matrix);
  if (inverse === undefined) return undefined;
  const pixel = { x: Math.hypot(matrix.a, matrix.b), y: Math.hypot(matrix.c, matrix.d) };
  const groupOverhang = {
    x: MAX_GROUP_OVERHANG_PX / pixel.x,
    y: MAX_GROUP_OVERHANG_PX / pixel.y,
  };
  const saved: boolean[] = [];
  let narrowed = false;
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
  const place = (points: Float64Array, toBox: Matrix): Placed => {
    charge(points.length * POINT_WORK);
    return compare(measureExtent(points, toBox), bbox, NO_OVERHANG);
  };
  const cut = (path: Path, placement: Matrix): Path | undefined => {
    if (path.points.length > MAX_CUT_POINTS) return undefined;
    const toBox = multiply(placement, inverse);
    let longest = 0;
    if (hasCurves(path)) {
      const { minX, minY, maxX, maxY } = measureExtent(path.points, toBox);
      longest = Math.max((maxX - minX) * pixel.x, (maxY - minY) * pixel.y);
      if (!(longest <= MAX_CURVE_PX)) return undefined;
    }
    return cutToBox(path, toBox, bbox, longest);
  };
  const guarded: DrawTarget = {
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
      if (narrowed || place(path.points, multiply(placement, inverse)) === 'inside') {
        clipPath(path, rule, placement);
        narrowed = true;
        return;
      }
      const inner = cut(path, placement);
      clipPath(inner ?? path, rule, inner === undefined ? placement : matrix);
      if (inner !== undefined) narrowed = true;
    },
    fillPath(path, rule, placement, color, paint, source) {
      const draw = (shape: Path, shapeMatrix: Matrix): void => {
        target.fillPath(shape, rule, shapeMatrix, color, paint, source);
      };
      const placed = narrowed ? 'inside' : place(path.points, multiply(placement, inverse));
      if (placed === 'outside') return;
      if (placed === 'inside') {
        draw(path, placement);
        return;
      }
      const inner = cut(path, placement);
      if (inner !== undefined) draw(inner, matrix);
      else clipped(() => draw(path, placement));
    },
    strokePath(path, style, placement, color, paint, source) {
      const draw = (): void => {
        target.strokePath(path, style, placement, color, paint, source);
      };
      const outline = segmentOutline(path, style);
      const fits =
        outline !== undefined && place(outline, multiply(placement, inverse)) === 'inside';
      if (fits) draw();
      else clipped(draw);
    },
    showGlyphs(run) {
      clipped(() => {
        target.showGlyphs(run);
      });
    },
    drawImage(image, placement, paint, stencil) {
      clipped(() => {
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
            const extent = measureExtent(corners, multiply(group.matrix, inverse));
            const draw = (): boolean => drawRepeatedGroup(group, paint);
            return compare(extent, bbox, groupOverhang) === 'inside' ? draw() : clipped(draw);
          },
        }),
  };
  coarseClips.set(guarded, coarseClips.get(target) ?? clipPath);
  return guarded;
}

function segmentOutline(path: Path, style: StrokeStyle): Float64Array | undefined {
  const { verbs, points } = path;
  const straight =
    verbs.length === SEGMENT.length && SEGMENT.every((verb, at) => verbs[at] === verb);
  if (!straight || style.dash.lengths.length > 0 || !(style.width > 0)) return undefined;
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = points;
  const length = Math.hypot(x1 - x0, y1 - y0);
  if (!(length > 0)) return undefined;
  const reach = style.width / 2 / length;
  const [alongX, alongY] = [(x1 - x0) * reach, (y1 - y0) * reach];
  const cap = style.cap === 'butt' ? 0 : 1;
  const [fromX, fromY] = [x0 - alongX * cap, y0 - alongY * cap];
  const [toX, toY] = [x1 + alongX * cap, y1 + alongY * cap];
  return Float64Array.of(
    fromX - alongY,
    fromY + alongX,
    toX - alongY,
    toY + alongX,
    toX + alongY,
    toY - alongX,
    fromX + alongY,
    fromY - alongX,
  );
}

function measureExtent(points: Float64Array, { a, b, c, d, e, f }: Matrix): Extent {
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
  return { minX, minY, maxX, maxY };
}

function compare(
  { minX, minY, maxX, maxY }: Extent,
  { left, bottom, right, top }: FormBBox,
  overhang: Overhang,
): Placed {
  if (maxX <= left || minX >= right || maxY <= bottom || minY >= top) return 'outside';
  const slackX = Math.max(overhang.x, (right - left) * EDGE_TOLERANCE);
  const slackY = Math.max(overhang.y, (top - bottom) * EDGE_TOLERANCE);
  const inside =
    minX >= left - slackX &&
    maxX <= right + slackX &&
    minY >= bottom - slackY &&
    maxY <= top + slackY;
  return inside ? 'inside' : 'partial';
}
