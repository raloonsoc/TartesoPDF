export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'darken'
  | 'lighten'
  | 'color-dodge'
  | 'color-burn'
  | 'hard-light'
  | 'soft-light'
  | 'difference'
  | 'exclusion'
  | 'hue'
  | 'saturation'
  | 'color'
  | 'luminosity';

export const BLEND_MODES: readonly BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
];

export const NORMAL_BLEND_CODE = BLEND_MODES.indexOf('normal');
const LAST_SEPARABLE_MODE = BLEND_MODES.indexOf('exclusion');
const LUMINANCE_RED = 0.3;
const LUMINANCE_GREEN = 0.59;
const LUMINANCE_BLUE = 0.11;
const HALF = 0.5;
const QUARTER = 0.25;
const MINIMUM = 0;
const MAXIMUM = 1;
const SATURATION = new Float64Array(3);

export function isBlendMode(value: string): value is BlendMode {
  for (const mode of BLEND_MODES) {
    if (mode === value) return true;
  }
  return false;
}

export function separableModeCode(mode: BlendMode): number | undefined {
  const code = BLEND_MODES.indexOf(mode);
  return code <= LAST_SEPARABLE_MODE ? code : undefined;
}

export function blendRgb(
  mode: BlendMode,
  backdropRed: number,
  backdropGreen: number,
  backdropBlue: number,
  sourceRed: number,
  sourceGreen: number,
  sourceBlue: number,
  output: Float64Array,
): void {
  switch (mode) {
    case 'normal':
      output[0] = sourceRed;
      output[1] = sourceGreen;
      output[2] = sourceBlue;
      return;
    case 'multiply':
      output[0] = backdropRed * sourceRed;
      output[1] = backdropGreen * sourceGreen;
      output[2] = backdropBlue * sourceBlue;
      return;
    case 'screen':
      output[0] = screen(backdropRed, sourceRed);
      output[1] = screen(backdropGreen, sourceGreen);
      output[2] = screen(backdropBlue, sourceBlue);
      return;
    case 'overlay':
      output[0] = overlay(backdropRed, sourceRed);
      output[1] = overlay(backdropGreen, sourceGreen);
      output[2] = overlay(backdropBlue, sourceBlue);
      return;
    case 'darken':
      output[0] = Math.min(backdropRed, sourceRed);
      output[1] = Math.min(backdropGreen, sourceGreen);
      output[2] = Math.min(backdropBlue, sourceBlue);
      return;
    case 'lighten':
      output[0] = Math.max(backdropRed, sourceRed);
      output[1] = Math.max(backdropGreen, sourceGreen);
      output[2] = Math.max(backdropBlue, sourceBlue);
      return;
    case 'color-dodge':
      output[0] = colorDodge(backdropRed, sourceRed);
      output[1] = colorDodge(backdropGreen, sourceGreen);
      output[2] = colorDodge(backdropBlue, sourceBlue);
      return;
    case 'color-burn':
      output[0] = colorBurn(backdropRed, sourceRed);
      output[1] = colorBurn(backdropGreen, sourceGreen);
      output[2] = colorBurn(backdropBlue, sourceBlue);
      return;
    case 'hard-light':
      output[0] = hardLight(backdropRed, sourceRed);
      output[1] = hardLight(backdropGreen, sourceGreen);
      output[2] = hardLight(backdropBlue, sourceBlue);
      return;
    case 'soft-light':
      output[0] = softLight(backdropRed, sourceRed);
      output[1] = softLight(backdropGreen, sourceGreen);
      output[2] = softLight(backdropBlue, sourceBlue);
      return;
    case 'difference':
      output[0] = Math.abs(backdropRed - sourceRed);
      output[1] = Math.abs(backdropGreen - sourceGreen);
      output[2] = Math.abs(backdropBlue - sourceBlue);
      return;
    case 'exclusion':
      output[0] = exclusion(backdropRed, sourceRed);
      output[1] = exclusion(backdropGreen, sourceGreen);
      output[2] = exclusion(backdropBlue, sourceBlue);
      return;
    case 'hue':
      setSaturation(
        sourceRed,
        sourceGreen,
        sourceBlue,
        saturation(backdropRed, backdropGreen, backdropBlue),
        SATURATION,
      );
      setLuminosity(
        SATURATION[0] ?? 0,
        SATURATION[1] ?? 0,
        SATURATION[2] ?? 0,
        luminosity(backdropRed, backdropGreen, backdropBlue),
        output,
      );
      return;
    case 'saturation':
      setSaturation(
        backdropRed,
        backdropGreen,
        backdropBlue,
        saturation(sourceRed, sourceGreen, sourceBlue),
        SATURATION,
      );
      setLuminosity(
        SATURATION[0] ?? 0,
        SATURATION[1] ?? 0,
        SATURATION[2] ?? 0,
        luminosity(backdropRed, backdropGreen, backdropBlue),
        output,
      );
      return;
    case 'color':
      setLuminosity(
        sourceRed,
        sourceGreen,
        sourceBlue,
        luminosity(backdropRed, backdropGreen, backdropBlue),
        output,
      );
      return;
    case 'luminosity':
      setLuminosity(
        backdropRed,
        backdropGreen,
        backdropBlue,
        luminosity(sourceRed, sourceGreen, sourceBlue),
        output,
      );
      return;
  }
}

function screen(backdrop: number, source: number): number {
  return backdrop + source - backdrop * source;
}

function overlay(backdrop: number, source: number): number {
  if (backdrop <= HALF) return 2 * backdrop * source;
  return 1 - 2 * (1 - backdrop) * (1 - source);
}

function hardLight(backdrop: number, source: number): number {
  if (source <= HALF) return 2 * backdrop * source;
  return 1 - 2 * (1 - backdrop) * (1 - source);
}

function colorDodge(backdrop: number, source: number): number {
  if (backdrop === MINIMUM) return MINIMUM;
  if (source === MAXIMUM) return MAXIMUM;
  return Math.min(MAXIMUM, backdrop / (1 - source));
}

function colorBurn(backdrop: number, source: number): number {
  if (backdrop === MAXIMUM) return MAXIMUM;
  if (source === MINIMUM) return MINIMUM;
  return 1 - Math.min(MAXIMUM, (1 - backdrop) / source);
}

function softLight(backdrop: number, source: number): number {
  if (source <= HALF) return backdrop - (1 - 2 * source) * backdrop * (1 - backdrop);
  const curved =
    backdrop <= QUARTER
      ? ((16 * backdrop - 12) * backdrop + 4) * backdrop
      : Math.sqrt(Math.max(backdrop, 0));
  return backdrop + (2 * source - 1) * (curved - backdrop);
}

function exclusion(backdrop: number, source: number): number {
  return backdrop + source - 2 * backdrop * source;
}

function luminosity(red: number, green: number, blue: number): number {
  return LUMINANCE_RED * red + LUMINANCE_GREEN * green + LUMINANCE_BLUE * blue;
}

function saturation(red: number, green: number, blue: number): number {
  return Math.max(red, green, blue) - Math.min(red, green, blue);
}

function setSaturation(
  red: number,
  green: number,
  blue: number,
  target: number,
  output: Float64Array,
): void {
  const minimum = Math.min(red, green, blue);
  const maximum = Math.max(red, green, blue);
  if (!(maximum > minimum)) {
    output[0] = 0;
    output[1] = 0;
    output[2] = 0;
    return;
  }
  const middle = red + green + blue - minimum - maximum;
  const scaled = ((middle - minimum) * target) / (maximum - minimum);
  output[0] = mapSaturation(red, minimum, maximum, scaled, target);
  output[1] = mapSaturation(green, minimum, maximum, scaled, target);
  output[2] = mapSaturation(blue, minimum, maximum, scaled, target);
}

function mapSaturation(
  value: number,
  minimum: number,
  maximum: number,
  scaled: number,
  target: number,
): number {
  if (value === maximum) return target;
  if (value === minimum) return 0;
  return scaled;
}

function setLuminosity(
  red: number,
  green: number,
  blue: number,
  target: number,
  output: Float64Array,
): void {
  let shiftedRed = red;
  let shiftedGreen = green;
  let shiftedBlue = blue;
  const delta = target - luminosity(red, green, blue);
  shiftedRed += delta;
  shiftedGreen += delta;
  shiftedBlue += delta;
  const minimum = Math.min(shiftedRed, shiftedGreen, shiftedBlue);
  const maximum = Math.max(shiftedRed, shiftedGreen, shiftedBlue);
  if (minimum < 0) {
    const denominator = target - minimum;
    if (denominator > 0) {
      shiftedRed = target + ((shiftedRed - target) * target) / denominator;
      shiftedGreen = target + ((shiftedGreen - target) * target) / denominator;
      shiftedBlue = target + ((shiftedBlue - target) * target) / denominator;
    }
  }
  if (maximum > 1) {
    const denominator = maximum - target;
    if (denominator > 0) {
      shiftedRed = target + ((shiftedRed - target) * (1 - target)) / denominator;
      shiftedGreen = target + ((shiftedGreen - target) * (1 - target)) / denominator;
      shiftedBlue = target + ((shiftedBlue - target) * (1 - target)) / denominator;
    }
  }
  output[0] = clamp(shiftedRed);
  output[1] = clamp(shiftedGreen);
  output[2] = clamp(shiftedBlue);
}

function clamp(value: number): number {
  if (!(value > 0)) return 0;
  if (value > 1) return 1;
  return value;
}
