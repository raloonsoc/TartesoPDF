import { labToXyzRatio, type WhitePoint, writeSrgb } from './cie-color.ts';
import { writeCmykRgb } from './device-cmyk.ts';
import type { Color } from './draw-target.ts';
import type { CompiledFunction } from './pdf-function.ts';
import { type ProfileTransform, writeProfileRgb } from './profile-transform.ts';

type ColorSpaceShape = {
  readonly components: number;
  readonly ranges: Float64Array;
};

export type ColorSpace = ColorSpaceShape &
  (
    | { readonly kind: 'gray' | 'rgb' }
    | { readonly kind: 'cmyk'; readonly direct: boolean }
    | {
        readonly kind: 'cal-gray';
        readonly gamma: number;
        readonly white: WhitePoint;
        readonly toLinear: Float64Array;
      }
    | {
        readonly kind: 'cal-rgb';
        readonly gamma: Float64Array;
        readonly matrix: Float64Array;
        readonly toLinear: Float64Array;
      }
    | { readonly kind: 'lab'; readonly white: WhitePoint; readonly toLinear: Float64Array }
    | {
        readonly kind: 'indexed';
        readonly base: ColorSpace;
        readonly table: Float64Array;
        readonly palette: Float64Array;
      }
    | {
        readonly kind: 'tint';
        readonly alternate: ColorSpace;
        readonly transform: CompiledFunction;
        readonly tints: Float64Array;
        readonly outputs: Float64Array;
      }
    | { readonly kind: 'none' }
    | { readonly kind: 'icc'; readonly alternate: ColorSpace; readonly clipped: Float64Array }
    | { readonly kind: 'profile'; readonly profile: ProfileTransform }
  );

export type ActiveColorSpace =
  | ColorSpace
  | { readonly kind: 'pattern'; readonly base: ColorSpace | undefined }
  | { readonly kind: 'unsupported' };

export const CHANNEL_MAX = 255;

export const MAX_COLOR_COMPONENTS = 32;
export const BLACK_COLOR: Color = { red: 0, green: 0, blue: 0 };
export const DEVICE_GRAY: ColorSpace = deviceSpace('gray', 1);
export const DEVICE_RGB: ColorSpace = deviceSpace('rgb', 3);
export const DEVICE_CMYK: ColorSpace = cmykSpace(false);
export const DIRECT_CMYK: ColorSpace = cmykSpace(true);

export function unitRanges(components: number): Float64Array {
  const ranges = new Float64Array(components * 2);
  for (let index = 0; index < components; index++) ranges[2 * index + 1] = 1;
  return ranges;
}

export function withoutIccIdentity(space: ColorSpace): ColorSpace {
  if (space.kind !== 'icc') return space;
  const unit = space.ranges.every((bound, index) => bound === index % 2);
  return unit ? withoutIccIdentity(space.alternate) : space;
}

export function paintsNothing(space: ActiveColorSpace): boolean {
  if (space.kind === 'pattern') return space.base?.kind === 'none';
  return space.kind === 'unsupported' || space.kind === 'none';
}

export function defaultDecode(space: ColorSpace, bitsPerComponent: number): number[] {
  if (space.kind === 'indexed') return [0, 2 ** bitsPerComponent - 1];
  return [...space.ranges];
}

export function initialColor(space: ColorSpace): Color {
  const components = new Float64Array(space.components);
  if (space.kind === 'cmyk') components[3] = 1;
  if (space.kind === 'tint' || space.kind === 'none') components.fill(1);
  return colorFromComponents(space, components);
}

const scratch = new Float64Array(3);
const profileValues = new Float64Array(3);

export function colorFromComponents(space: ColorSpace, components: Float64Array): Color {
  writeRgb(space, components, scratch);
  return {
    red: toChannel(scratch[0] ?? 0),
    green: toChannel(scratch[1] ?? 0),
    blue: toChannel(scratch[2] ?? 0),
  };
}

export function toChannel(value: number): number {
  return Math.round(value * CHANNEL_MAX);
}

export function writeRgb(space: ColorSpace, components: Float64Array, rgb: Float64Array): void {
  const { ranges } = space;
  switch (space.kind) {
    case 'gray':
      rgb.fill(component(ranges, components, 0));
      return;
    case 'rgb':
      rgb[0] = component(ranges, components, 0);
      rgb[1] = component(ranges, components, 1);
      rgb[2] = component(ranges, components, 2);
      return;
    case 'cmyk':
      if (space.direct) writeDirectCmykRgb(ranges, components, rgb);
      else {
        writeCmykRgb(
          component(ranges, components, 0),
          component(ranges, components, 1),
          component(ranges, components, 2),
          component(ranges, components, 3),
          rgb,
        );
      }
      return;
    case 'cal-gray': {
      const level = component(ranges, components, 0) ** space.gamma;
      const [x, y, z] = space.white;
      writeSrgb(space.toLinear, x * level, y * level, z * level, rgb);
      return;
    }
    default:
      writeDerivedRgb(space, components, rgb);
  }
}

function writeDirectCmykRgb(
  ranges: Float64Array,
  components: Float64Array,
  rgb: Float64Array,
): void {
  const black = component(ranges, components, 3);
  rgb[0] = 1 - Math.min(1, component(ranges, components, 0) + black);
  rgb[1] = 1 - Math.min(1, component(ranges, components, 1) + black);
  rgb[2] = 1 - Math.min(1, component(ranges, components, 2) + black);
}

function writeDerivedRgb(
  space: Extract<
    ColorSpace,
    { kind: 'cal-rgb' | 'lab' | 'indexed' | 'tint' | 'none' | 'icc' | 'profile' }
  >,
  components: Float64Array,
  rgb: Float64Array,
): void {
  const { ranges } = space;
  switch (space.kind) {
    case 'cal-rgb': {
      const a = component(ranges, components, 0) ** (space.gamma[0] ?? 1);
      const b = component(ranges, components, 1) ** (space.gamma[1] ?? 1);
      const c = component(ranges, components, 2) ** (space.gamma[2] ?? 1);
      const m = space.matrix;
      writeSrgb(
        space.toLinear,
        (m[0] ?? 0) * a + (m[3] ?? 0) * b + (m[6] ?? 0) * c,
        (m[1] ?? 0) * a + (m[4] ?? 0) * b + (m[7] ?? 0) * c,
        (m[2] ?? 0) * a + (m[5] ?? 0) * b + (m[8] ?? 0) * c,
        rgb,
      );
      return;
    }
    case 'lab': {
      const middle = (component(ranges, components, 0) + 16) / 116;
      writeSrgb(
        space.toLinear,
        space.white[0] * labToXyzRatio(middle + component(ranges, components, 1) / 500),
        space.white[1] * labToXyzRatio(middle),
        space.white[2] * labToXyzRatio(middle - component(ranges, components, 2) / 200),
        rgb,
      );
      return;
    }
    case 'indexed': {
      const offset = 3 * Math.round(component(ranges, components, 0));
      rgb[0] = space.palette[offset] ?? 0;
      rgb[1] = space.palette[offset + 1] ?? 0;
      rgb[2] = space.palette[offset + 2] ?? 0;
      return;
    }
    case 'tint':
      for (let index = 0; index < space.components; index++) {
        space.tints[index] = component(ranges, components, index);
      }
      space.transform.evaluate(space.tints, space.outputs, 0);
      writeRgb(space.alternate, space.outputs, rgb);
      return;
    case 'none':
      rgb.fill(1);
      return;
    case 'icc':
      for (let index = 0; index < space.components; index++) {
        space.clipped[index] = component(ranges, components, index);
      }
      writeRgb(space.alternate, space.clipped, rgb);
      return;
    case 'profile':
      for (let index = 0; index < space.components; index++) {
        profileValues[index] = component(ranges, components, index);
      }
      writeProfileRgb(space.profile, profileValues, rgb);
  }
}

function component(ranges: Float64Array, components: Float64Array, index: number): number {
  const value = Number(components[index] ?? 0);
  const low = Number(ranges[2 * index] ?? 0);
  const high = Number(ranges[2 * index + 1] ?? 1);
  if (!(value > low)) return low;
  return Math.min(value, high);
}

function deviceSpace(kind: 'gray' | 'rgb', components: number): ColorSpace {
  return { kind, components, ranges: unitRanges(components) };
}

function cmykSpace(direct: boolean): ColorSpace {
  return { kind: 'cmyk', direct, components: 4, ranges: unitRanges(4) };
}
