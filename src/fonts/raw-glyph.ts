import { FontError } from './font-error.ts';
import { type Outline, PathVerb } from './outline.ts';

export type RawGlyph = {
  readonly xs: Float64Array;
  readonly ys: Float64Array;
  readonly onCurve: Uint8Array;
  readonly contourEnds: Uint32Array;
};

export const EMPTY_RAW_GLYPH: RawGlyph = {
  xs: new Float64Array(0),
  ys: new Float64Array(0),
  onCurve: new Uint8Array(0),
  contourEnds: new Uint32Array(0),
};

export const EMPTY_OUTLINE: Outline = {
  verbs: new Uint8Array(0),
  points: new Float64Array(0),
};

export const MAX_GLYPH_POINTS = 131_072;

const GROWTH_FACTOR = 2;
const INITIAL_POINT_CAPACITY = 16;
const INITIAL_CONTOUR_CAPACITY = 4;
const INITIAL_VERB_CAPACITY = 16;
const INITIAL_OUTLINE_COORDINATES = 32;
const POINT_COORDINATES = 2;
const MIDPOINT_DIVISOR = 2;
const MIN_CONTOUR_POINTS = 2;

function valueAt(values: Float64Array, index: number): number {
  const value = values[index];
  if (value === undefined) throw new FontError(`Punto fuera de rango: ${index}`);
  return value;
}

function flagAt(values: Uint8Array, index: number): number {
  const value = values[index];
  if (value === undefined) throw new FontError(`Bandera fuera de rango: ${index}`);
  return value;
}

function growLength(current: number, required: number): number {
  let length = Math.max(current, 1);
  while (length < required) length *= GROWTH_FACTOR;
  return length;
}

export class RawGlyphBuilder {
  private xs = new Float64Array(INITIAL_POINT_CAPACITY);
  private ys = new Float64Array(INITIAL_POINT_CAPACITY);
  private onCurve = new Uint8Array(INITIAL_POINT_CAPACITY);
  private contourEnds = new Uint32Array(INITIAL_CONTOUR_CAPACITY);
  private pointCountValue = 0;
  private contourCountValue = 0;

  get pointCount(): number {
    return this.pointCountValue;
  }

  xAt(index: number): number {
    return valueAt(this.xs, index);
  }

  yAt(index: number): number {
    return valueAt(this.ys, index);
  }

  private ensurePoints(required: number): void {
    if (required <= this.xs.length) return;
    if (required > MAX_GLYPH_POINTS) {
      throw new FontError(`El glifo supera el tope de ${MAX_GLYPH_POINTS} puntos`);
    }
    const capacity = growLength(this.xs.length, required);
    const xs = new Float64Array(capacity);
    xs.set(this.xs);
    this.xs = xs;
    const ys = new Float64Array(capacity);
    ys.set(this.ys);
    this.ys = ys;
    const onCurve = new Uint8Array(capacity);
    onCurve.set(this.onCurve);
    this.onCurve = onCurve;
  }

  private ensureContours(required: number): void {
    if (required <= this.contourEnds.length) return;
    const capacity = growLength(this.contourEnds.length, required);
    const contourEnds = new Uint32Array(capacity);
    contourEnds.set(this.contourEnds);
    this.contourEnds = contourEnds;
  }

  appendTransformed(
    child: RawGlyph,
    a: number,
    b: number,
    c: number,
    d: number,
    tx: number,
    ty: number,
  ): void {
    const base = this.pointCountValue;
    const requiredPoints = base + child.xs.length;
    this.ensurePoints(requiredPoints);
    for (let index = 0; index < child.xs.length; index++) {
      const x = child.xs[index];
      const y = child.ys[index];
      const onCurve = child.onCurve[index];
      if (x === undefined || y === undefined || onCurve === undefined) {
        throw new FontError(`Componente incompleto en el punto ${index}`);
      }
      const target = base + index;
      this.xs[target] = a * x + c * y + tx;
      this.ys[target] = b * x + d * y + ty;
      this.onCurve[target] = onCurve;
    }
    this.pointCountValue = requiredPoints;
    const baseContour = this.contourCountValue;
    const requiredContours = baseContour + child.contourEnds.length;
    this.ensureContours(requiredContours);
    for (let index = 0; index < child.contourEnds.length; index++) {
      const end = child.contourEnds[index];
      if (end === undefined) throw new FontError('Componente sin punto final de contorno');
      this.contourEnds[baseContour + index] = base + end;
    }
    this.contourCountValue = requiredContours;
  }

  build(): RawGlyph {
    if (this.pointCountValue === 0) return EMPTY_RAW_GLYPH;
    return {
      xs: this.xs.slice(0, this.pointCountValue),
      ys: this.ys.slice(0, this.pointCountValue),
      onCurve: this.onCurve.slice(0, this.pointCountValue),
      contourEnds: this.contourEnds.slice(0, this.contourCountValue),
    };
  }
}

class OutlineBuilder {
  private verbs = new Uint8Array(INITIAL_VERB_CAPACITY);
  private points = new Float64Array(INITIAL_OUTLINE_COORDINATES);
  private verbCount = 0;
  private coordinateCount = 0;

  private ensureVerbs(extra: number): void {
    const required = this.verbCount + extra;
    if (required <= this.verbs.length) return;
    const grown = new Uint8Array(growLength(this.verbs.length, required));
    grown.set(this.verbs);
    this.verbs = grown;
  }

  private ensureCoordinates(extra: number): void {
    const required = this.coordinateCount + extra;
    if (required <= this.points.length) return;
    const grown = new Float64Array(growLength(this.points.length, required));
    grown.set(this.points);
    this.points = grown;
  }

  private addPoint(x: number, y: number): void {
    this.ensureCoordinates(POINT_COORDINATES);
    this.points[this.coordinateCount] = x;
    this.points[this.coordinateCount + 1] = y;
    this.coordinateCount += POINT_COORDINATES;
  }

  move(x: number, y: number): void {
    this.ensureVerbs(1);
    this.verbs[this.verbCount] = PathVerb.move;
    this.verbCount++;
    this.addPoint(x, y);
  }

  line(x: number, y: number): void {
    this.ensureVerbs(1);
    this.verbs[this.verbCount] = PathVerb.line;
    this.verbCount++;
    this.addPoint(x, y);
  }

  quadratic(controlX: number, controlY: number, x: number, y: number): void {
    this.ensureVerbs(1);
    this.verbs[this.verbCount] = PathVerb.quadratic;
    this.verbCount++;
    this.addPoint(controlX, controlY);
    this.addPoint(x, y);
  }

  close(): void {
    this.ensureVerbs(1);
    this.verbs[this.verbCount] = PathVerb.close;
    this.verbCount++;
  }

  finish(): Outline {
    if (this.verbCount === 0) return EMPTY_OUTLINE;
    return {
      verbs: this.verbs.slice(0, this.verbCount),
      points: this.points.slice(0, this.coordinateCount),
    };
  }
}

function appendContour(builder: OutlineBuilder, raw: RawGlyph, start: number, end: number): void {
  let firstOnCurve = -1;
  for (let index = start; index <= end; index++) {
    if (flagAt(raw.onCurve, index) !== 0) {
      firstOnCurve = index;
      break;
    }
  }
  if (firstOnCurve < 0) {
    const firstX = valueAt(raw.xs, start);
    const firstY = valueAt(raw.ys, start);
    const lastX = valueAt(raw.xs, end);
    const lastY = valueAt(raw.ys, end);
    const startX = (lastX + firstX) / MIDPOINT_DIVISOR;
    const startY = (lastY + firstY) / MIDPOINT_DIVISOR;
    builder.move(startX, startY);
    let controlX = firstX;
    let controlY = firstY;
    for (let index = start + 1; index <= end; index++) {
      const x = valueAt(raw.xs, index);
      const y = valueAt(raw.ys, index);
      builder.quadratic(
        controlX,
        controlY,
        (controlX + x) / MIDPOINT_DIVISOR,
        (controlY + y) / MIDPOINT_DIVISOR,
      );
      controlX = x;
      controlY = y;
    }
    builder.quadratic(controlX, controlY, startX, startY);
    builder.close();
    return;
  }
  const count = end - start + 1;
  const startX = valueAt(raw.xs, firstOnCurve);
  const startY = valueAt(raw.ys, firstOnCurve);
  builder.move(startX, startY);
  let hasControl = false;
  let controlX = 0;
  let controlY = 0;
  for (let step = 1; step < count; step++) {
    const offset = firstOnCurve - start + step;
    const index = start + (offset % count);
    const x = valueAt(raw.xs, index);
    const y = valueAt(raw.ys, index);
    if (flagAt(raw.onCurve, index) !== 0) {
      if (hasControl) {
        builder.quadratic(controlX, controlY, x, y);
        hasControl = false;
      } else {
        builder.line(x, y);
      }
    } else {
      if (hasControl) {
        builder.quadratic(
          controlX,
          controlY,
          (controlX + x) / MIDPOINT_DIVISOR,
          (controlY + y) / MIDPOINT_DIVISOR,
        );
      }
      controlX = x;
      controlY = y;
      hasControl = true;
    }
  }
  if (hasControl) builder.quadratic(controlX, controlY, startX, startY);
  builder.close();
}

export function rawToOutline(raw: RawGlyph): Outline {
  if (raw.xs.length === 0 || raw.contourEnds.length === 0) return EMPTY_OUTLINE;
  const builder = new OutlineBuilder();
  let start = 0;
  for (let index = 0; index < raw.contourEnds.length; index++) {
    const end = raw.contourEnds[index];
    if (end === undefined) throw new FontError('Falta el punto final de un contorno');
    if (end + 1 < start) throw new FontError('Contorno de glifo fuera de orden');
    if (end - start + 1 >= MIN_CONTOUR_POINTS) appendContour(builder, raw, start, end);
    start = end + 1;
  }
  return builder.finish();
}
