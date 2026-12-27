import { ByteReader } from './byte-reader.ts';
import { FontError } from './font-error.ts';
import type { Outline } from './outline.ts';
import {
  EMPTY_OUTLINE,
  EMPTY_RAW_GLYPH,
  MAX_GLYPH_POINTS,
  RawGlyphBuilder,
  rawToOutline,
  type RawGlyph,
} from './raw-glyph.ts';

export type LocaFormat = 'short' | 'long';

const GLYPH_HEADER_SIZE = 10;
const GLYPH_BBOX_SIZE = 8;
const LOCA_SHORT_ENTRY_SIZE = 2;
const LOCA_LONG_ENTRY_SIZE = 4;
const LOCA_SHORT_SCALE = 2;
const MAX_COMPONENT_DEPTH = 16;
const MAX_TOTAL_COMPONENTS = 10_000;
const FLAG_ON_CURVE = 0x01;
const FLAG_X_SHORT = 0x02;
const FLAG_Y_SHORT = 0x04;
const FLAG_REPEAT = 0x08;
const FLAG_X_SAME_OR_POSITIVE = 0x10;
const FLAG_Y_SAME_OR_POSITIVE = 0x20;
const COMPOUND_ARG_1_AND_2_ARE_WORDS = 0x0001;
const COMPOUND_ARGS_ARE_XY_VALUES = 0x0002;
const COMPOUND_WE_HAVE_A_SCALE = 0x0008;
const COMPOUND_MORE_COMPONENTS = 0x0020;
const COMPOUND_WE_HAVE_AN_X_AND_Y_SCALE = 0x0040;
const COMPOUND_WE_HAVE_A_TWO_BY_TWO = 0x0080;
const COMPOUND_SCALED_COMPONENT_OFFSET = 0x0800;
const COMPOUND_UNSCALED_COMPONENT_OFFSET = 0x1000;

class GlyphDataError extends FontError {}

type ExpansionState = {
  readonly active: Set<number>;
  componentCount: number;
};

type ComponentArgs =
  | { readonly kind: 'xy'; readonly x: number; readonly y: number }
  | { readonly kind: 'points'; readonly parent: number; readonly child: number };

type ComponentTransform = {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
};

function wrapGlyphError(error: unknown, glyph: number): GlyphDataError {
  if (error instanceof GlyphDataError) return error;
  const detail = error instanceof Error ? error.message : String(error);
  return new GlyphDataError(`El glifo ${glyph} está dañado: ${detail}`, { cause: error });
}

function flagAt(flags: Uint8Array, index: number): number {
  const flag = flags[index];
  if (flag === undefined) throw new GlyphDataError(`Faltan banderas en el punto ${index}`);
  return flag;
}

function readSimpleGlyph(reader: ByteReader, numberOfContours: number, glyph: number): RawGlyph {
  try {
    reader.checkRange(reader.offset, numberOfContours * 2);
    const contourEnds = new Uint32Array(numberOfContours);
    let previousEnd = -1;
    for (let index = 0; index < numberOfContours; index++) {
      const end = reader.u16();
      if (end < previousEnd) {
        throw new GlyphDataError(`Contorno fuera de orden en el glifo ${glyph}`);
      }
      contourEnds[index] = end;
      previousEnd = end;
    }
    const instructionLength = reader.u16();
    reader.skip(instructionLength);
    const pointCount = previousEnd + 1;
    if (pointCount > MAX_GLYPH_POINTS) {
      throw new GlyphDataError(`El glifo ${glyph} supera el tope de ${MAX_GLYPH_POINTS} puntos`);
    }
    const flags = new Uint8Array(pointCount);
    let flagIndex = 0;
    while (flagIndex < pointCount) {
      const flag = reader.u8();
      flags[flagIndex] = flag;
      flagIndex++;
      if ((flag & FLAG_REPEAT) !== 0) {
        const repeat = reader.u8();
        for (let count = 0; count < repeat; count++) {
          if (flagIndex >= pointCount) {
            throw new GlyphDataError(`La repetición de banderas desborda el glifo ${glyph}`);
          }
          flags[flagIndex] = flag;
          flagIndex++;
        }
      }
    }
    const xs = new Float64Array(pointCount);
    const ys = new Float64Array(pointCount);
    const onCurve = new Uint8Array(pointCount);
    let x = 0;
    for (let index = 0; index < pointCount; index++) {
      const flag = flagAt(flags, index);
      if ((flag & FLAG_ON_CURVE) !== 0) onCurve[index] = 1;
      let delta = 0;
      if ((flag & FLAG_X_SHORT) !== 0) {
        const magnitude = reader.u8();
        delta = (flag & FLAG_X_SAME_OR_POSITIVE) !== 0 ? magnitude : -magnitude;
      } else if ((flag & FLAG_X_SAME_OR_POSITIVE) === 0) {
        delta = reader.i16();
      }
      x += delta;
      xs[index] = x;
    }
    let y = 0;
    for (let index = 0; index < pointCount; index++) {
      const flag = flagAt(flags, index);
      let delta = 0;
      if ((flag & FLAG_Y_SHORT) !== 0) {
        const magnitude = reader.u8();
        delta = (flag & FLAG_Y_SAME_OR_POSITIVE) !== 0 ? magnitude : -magnitude;
      } else if ((flag & FLAG_Y_SAME_OR_POSITIVE) === 0) {
        delta = reader.i16();
      }
      y += delta;
      ys[index] = y;
    }
    return { xs, ys, onCurve, contourEnds };
  } catch (error) {
    throw wrapGlyphError(error, glyph);
  }
}

function readComponentArgs(reader: ByteReader, flags: number): ComponentArgs {
  const words = (flags & COMPOUND_ARG_1_AND_2_ARE_WORDS) !== 0;
  const hasOffset = (flags & COMPOUND_ARGS_ARE_XY_VALUES) !== 0;
  if (hasOffset) {
    const x = words ? reader.i16() : reader.i8();
    const y = words ? reader.i16() : reader.i8();
    return { kind: 'xy', x, y };
  }
  const parent = words ? reader.u16() : reader.u8();
  const child = words ? reader.u16() : reader.u8();
  return { kind: 'points', parent, child };
}

function readComponentTransform(reader: ByteReader, flags: number): ComponentTransform {
  if ((flags & COMPOUND_WE_HAVE_A_SCALE) !== 0) {
    const scale = reader.f2dot14();
    return { a: scale, b: 0, c: 0, d: scale };
  }
  if ((flags & COMPOUND_WE_HAVE_AN_X_AND_Y_SCALE) !== 0) {
    const xScale = reader.f2dot14();
    const yScale = reader.f2dot14();
    return { a: xScale, b: 0, c: 0, d: yScale };
  }
  if ((flags & COMPOUND_WE_HAVE_A_TWO_BY_TWO) !== 0) {
    const xScale = reader.f2dot14();
    const scale01 = reader.f2dot14();
    const scale10 = reader.f2dot14();
    const yScale = reader.f2dot14();
    return { a: xScale, b: scale01, c: scale10, d: yScale };
  }
  return { a: 1, b: 0, c: 0, d: 1 };
}

export class GlyphOutlineReader {
  private readonly loca: ByteReader;
  private readonly glyf: Uint8Array;
  private readonly locaFormat: LocaFormat;
  private readonly glyphCount: number;

  constructor(loca: Uint8Array, glyf: Uint8Array, locaFormat: LocaFormat, glyphCount: number) {
    this.loca = new ByteReader(loca);
    this.glyf = glyf;
    this.locaFormat = locaFormat;
    this.glyphCount = glyphCount;
  }

  private hasLocaEntry(glyph: number): boolean {
    const size = this.locaFormat === 'long' ? LOCA_LONG_ENTRY_SIZE : LOCA_SHORT_ENTRY_SIZE;
    return (glyph + 1) * size <= this.loca.length;
  }

  private locaOffset(glyph: number): number {
    if (this.locaFormat === 'long') {
      return this.loca.u32At(glyph * LOCA_LONG_ENTRY_SIZE);
    }
    return this.loca.u16At(glyph * LOCA_SHORT_ENTRY_SIZE) * LOCA_SHORT_SCALE;
  }

  hasDataFrom(first: number): boolean {
    for (let glyph = first; glyph < this.glyphCount; glyph++) {
      if (!this.hasLocaEntry(glyph)) return false;
      const start = this.locaOffset(glyph);
      const end = this.hasLocaEntry(glyph + 1) ? this.locaOffset(glyph + 1) : this.glyf.length;
      if (start !== end && start < this.glyf.length) return true;
    }
    return false;
  }

  outline(glyph: number): Outline {
    if (!Number.isInteger(glyph) || glyph < 0 || glyph >= this.glyphCount) {
      return EMPTY_OUTLINE;
    }
    const state: ExpansionState = { active: new Set<number>(), componentCount: 0 };
    const raw = this.loadGlyph(glyph, 0, state);
    return rawToOutline(raw);
  }

  private loadGlyph(glyph: number, depth: number, state: ExpansionState): RawGlyph {
    if (depth > MAX_COMPONENT_DEPTH) {
      throw new FontError(
        `El anidamiento de glifos compuestos supera el tope de ${MAX_COMPONENT_DEPTH}`,
      );
    }
    let start: number;
    let end: number;
    try {
      start = this.locaOffset(glyph);
      end = this.hasLocaEntry(glyph + 1) ? this.locaOffset(glyph + 1) : this.glyf.length;
    } catch (error) {
      throw wrapGlyphError(error, glyph);
    }
    if (start === end) return EMPTY_RAW_GLYPH;
    if (start >= this.glyf.length) {
      throw new GlyphDataError(`El glifo ${glyph} apunta fuera de la tabla glyf`);
    }
    if (end < start || end > this.glyf.length) end = this.glyf.length;
    const data = this.glyf.subarray(start, end);
    if (data.length < GLYPH_HEADER_SIZE) {
      throw new GlyphDataError(`El glifo ${glyph} está truncado`);
    }
    const reader = new ByteReader(data);
    let numberOfContours: number;
    try {
      numberOfContours = reader.i16();
      reader.skip(GLYPH_BBOX_SIZE);
    } catch (error) {
      throw wrapGlyphError(error, glyph);
    }
    if (numberOfContours === 0) return EMPTY_RAW_GLYPH;
    if (numberOfContours > 0) return readSimpleGlyph(reader, numberOfContours, glyph);
    return this.readCompositeGlyph(reader, glyph, depth, state);
  }

  private readCompositeGlyph(
    reader: ByteReader,
    glyph: number,
    depth: number,
    state: ExpansionState,
  ): RawGlyph {
    if (state.active.has(glyph)) {
      throw new FontError(`Ciclo entre glifos compuestos en el glifo ${glyph}`);
    }
    state.active.add(glyph);
    try {
      const builder = new RawGlyphBuilder();
      let addedComponents = 0;
      let flags = 0;
      do {
        let componentGlyph: number;
        let args: ComponentArgs;
        let transform: ComponentTransform;
        try {
          flags = reader.u16();
          componentGlyph = reader.u16();
          args = readComponentArgs(reader, flags);
          transform = readComponentTransform(reader, flags);
        } catch (error) {
          throw wrapGlyphError(error, glyph);
        }
        state.componentCount++;
        if (state.componentCount > MAX_TOTAL_COMPONENTS) {
          throw new FontError(`El glifo supera el tope de ${MAX_TOTAL_COMPONENTS} componentes`);
        }
        let child: RawGlyph | undefined;
        let translationX = 0;
        let translationY = 0;
        try {
          if (componentGlyph >= this.glyphCount) {
            throw new GlyphDataError(`Componente fuera de rango: ${componentGlyph}`);
          }
          child = this.loadGlyph(componentGlyph, depth + 1, state);
          if (args.kind === 'xy') {
            let dx = args.x;
            let dy = args.y;
            if (
              (flags & COMPOUND_SCALED_COMPONENT_OFFSET) !== 0 &&
              (flags & COMPOUND_UNSCALED_COMPONENT_OFFSET) === 0
            ) {
              const scaledX = transform.a * dx + transform.c * dy;
              const scaledY = transform.b * dx + transform.d * dy;
              dx = scaledX;
              dy = scaledY;
            }
            translationX = dx;
            translationY = dy;
          } else {
            const parentIndex = args.parent;
            const childIndex = args.child;
            if (parentIndex >= builder.pointCount) {
              throw new GlyphDataError(`Punto de anclaje fuera de rango en el glifo ${glyph}`);
            }
            const childX = child.xs[childIndex];
            const childY = child.ys[childIndex];
            if (childX === undefined || childY === undefined) {
              throw new GlyphDataError(`Punto de anclaje fuera de rango en el glifo ${glyph}`);
            }
            const transformedX = transform.a * childX + transform.c * childY;
            const transformedY = transform.b * childX + transform.d * childY;
            translationX = builder.xAt(parentIndex) - transformedX;
            translationY = builder.yAt(parentIndex) - transformedY;
          }
        } catch (error) {
          if (error instanceof GlyphDataError) {
            child = undefined;
          } else {
            throw error;
          }
        }
        if (child !== undefined) {
          builder.appendTransformed(
            child,
            transform.a,
            transform.b,
            transform.c,
            transform.d,
            translationX,
            translationY,
          );
          addedComponents++;
        }
      } while ((flags & COMPOUND_MORE_COMPONENTS) !== 0);
      if (addedComponents === 0) {
        throw new GlyphDataError(`El glifo compuesto ${glyph} no tiene componentes válidos`);
      }
      return builder.build();
    } finally {
      state.active.delete(glyph);
    }
  }
}
