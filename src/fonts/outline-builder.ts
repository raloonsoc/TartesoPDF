import { FontError } from './font-error.ts';
import { type Outline, PathVerb } from './outline.ts';

const INITIAL_VERB_CAPACITY = 16;
const INITIAL_COORDINATE_CAPACITY = 32;
const COORDINATES_PER_POINT = 2;
const CUBIC_POINTS = 3;
const GROWTH_FACTOR = 2;
const MAX_VERBS = 200_000;
const MAX_COORDINATES = 1_200_000;

function growLength(current: number, required: number, limit: number): number {
  let length = Math.max(current, 1);
  while (length < required) length *= GROWTH_FACTOR;
  if (length > limit) length = limit;
  return Math.max(length, required);
}

type PendingMove = {
  readonly x: number;
  readonly y: number;
};

export class OutlineBuilder {
  private verbs = new Uint8Array(INITIAL_VERB_CAPACITY);
  private points = new Float64Array(INITIAL_COORDINATE_CAPACITY);
  private verbCount = 0;
  private coordinateCount = 0;
  private pendingMove: PendingMove | undefined;
  private contourOpen = false;

  private ensureVerbs(extra: number): void {
    const required = this.verbCount + extra;
    if (required > MAX_VERBS)
      throw new FontError(`El contorno supera el tope de ${MAX_VERBS} operadores`);
    if (required <= this.verbs.length) return;
    const grown = new Uint8Array(growLength(this.verbs.length, required, MAX_VERBS));
    grown.set(this.verbs);
    this.verbs = grown;
  }

  private ensureCoordinates(extra: number): void {
    const required = this.coordinateCount + extra;
    if (required > MAX_COORDINATES) {
      throw new FontError(
        `El contorno supera el tope de ${MAX_COORDINATES / COORDINATES_PER_POINT} puntos`,
      );
    }
    if (required <= this.points.length) return;
    const grown = new Float64Array(growLength(this.points.length, required, MAX_COORDINATES));
    grown.set(this.points);
    this.points = grown;
  }

  private addPoint(x: number, y: number): void {
    this.ensureCoordinates(COORDINATES_PER_POINT);
    this.points[this.coordinateCount] = x;
    this.points[this.coordinateCount + 1] = y;
    this.coordinateCount += COORDINATES_PER_POINT;
  }

  private emitVerb(verb: number): void {
    this.ensureVerbs(1);
    this.verbs[this.verbCount] = verb;
    this.verbCount++;
  }

  private flushMove(): void {
    const move = this.pendingMove;
    if (move === undefined) return;
    this.pendingMove = undefined;
    this.emitVerb(PathVerb.move);
    this.addPoint(move.x, move.y);
  }

  moveTo(x: number, y: number): void {
    if (this.contourOpen) this.closePath();
    this.pendingMove = { x, y };
    this.contourOpen = true;
  }

  lineTo(x: number, y: number): void {
    this.requireContour();
    this.flushMove();
    this.emitVerb(PathVerb.line);
    this.addPoint(x, y);
  }

  quadraticTo(controlX: number, controlY: number, x: number, y: number): void {
    this.requireContour();
    this.flushMove();
    this.emitVerb(PathVerb.quadratic);
    this.addPoint(controlX, controlY);
    this.addPoint(x, y);
  }

  cubicTo(
    control1X: number,
    control1Y: number,
    control2X: number,
    control2Y: number,
    x: number,
    y: number,
  ): void {
    this.requireContour();
    this.flushMove();
    this.emitVerb(PathVerb.cubic);
    this.addPoint(control1X, control1Y);
    this.addPoint(control2X, control2Y);
    this.addPoint(x, y);
  }

  closePath(): void {
    if (!this.contourOpen) return;
    if (this.pendingMove === undefined) this.emitVerb(PathVerb.close);
    this.pendingMove = undefined;
    this.contourOpen = false;
  }

  appendOutline(outline: Outline, translateX = 0, translateY = 0): void {
    let coordinate = 0;
    for (let index = 0; index < outline.verbs.length; index++) {
      const verb = outline.verbs[index];
      if (verb === undefined) continue;
      if (verb === PathVerb.move) {
        const x = (outline.points[coordinate] ?? 0) + translateX;
        const y = (outline.points[coordinate + 1] ?? 0) + translateY;
        coordinate += COORDINATES_PER_POINT;
        this.moveTo(x, y);
      } else if (verb === PathVerb.line) {
        const x = (outline.points[coordinate] ?? 0) + translateX;
        const y = (outline.points[coordinate + 1] ?? 0) + translateY;
        coordinate += COORDINATES_PER_POINT;
        this.lineTo(x, y);
      } else if (verb === PathVerb.quadratic) {
        const controlX = (outline.points[coordinate] ?? 0) + translateX;
        const controlY = (outline.points[coordinate + 1] ?? 0) + translateY;
        const x = (outline.points[coordinate + 2] ?? 0) + translateX;
        const y = (outline.points[coordinate + 3] ?? 0) + translateY;
        coordinate += COORDINATES_PER_POINT * 2;
        this.quadraticTo(controlX, controlY, x, y);
      } else if (verb === PathVerb.cubic) {
        const c1x = (outline.points[coordinate] ?? 0) + translateX;
        const c1y = (outline.points[coordinate + 1] ?? 0) + translateY;
        const c2x = (outline.points[coordinate + 2] ?? 0) + translateX;
        const c2y = (outline.points[coordinate + 3] ?? 0) + translateY;
        const x = (outline.points[coordinate + 4] ?? 0) + translateX;
        const y = (outline.points[coordinate + 5] ?? 0) + translateY;
        coordinate += COORDINATES_PER_POINT * CUBIC_POINTS;
        this.cubicTo(c1x, c1y, c2x, c2y, x, y);
      } else if (verb === PathVerb.close) {
        this.closePath();
      }
    }
  }

  private requireContour(): void {
    if (!this.contourOpen) {
      throw new FontError('Operador de dibujo sin un moveto previo');
    }
  }

  finish(): Outline {
    this.closePath();
    if (this.verbCount === 0) return { verbs: new Uint8Array(0), points: new Float64Array(0) };
    return {
      verbs: this.verbs.slice(0, this.verbCount),
      points: this.points.slice(0, this.coordinateCount),
    };
  }
}
