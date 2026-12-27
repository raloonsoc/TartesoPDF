export const CIELAB_PARAMETER_COUNT = 7;

export type CielabEncoding = {
  readonly white: readonly [number, number, number];
  readonly decode: readonly number[];
};

const LIGHTNESS_RANGE = 100;
const A_RANGE = 170;
const B_RANGE = 200;
const D50_ILLUMINANT = 0x00443530;
const TEMPERATURE_PREFIX = 0x4354;
const PREFIX_SCALE = 0x10000;
const MIN_DAYLIGHT_KELVIN = 4000;
const MAX_DAYLIGHT_KELVIN = 25_000;
const WARM_DAYLIGHT_KELVIN = 7000;

const D50_WHITE: CielabEncoding['white'] = [0.9642, 1, 0.8249];

const ILLUMINANTS: ReadonlyMap<number, CielabEncoding['white']> = new Map([
  [D50_ILLUMINANT, D50_WHITE],
  [0x00443635, [0.9505, 1, 1.089]],
  [0x00443735, [0.9497, 1, 1.2264]],
  [0x00005341, [1.0985, 1, 0.3558]],
  [0x00005343, [0.9807, 1, 1.1822]],
  [0x00004632, [0.9918, 1, 0.6739]],
  [0x00004637, [0.9504, 1, 1.0875]],
  [0x00463131, [1.0096, 1, 0.6435]],
]);

export function cielabEncoding(
  parameters: readonly number[] | undefined,
  depths: readonly number[],
): CielabEncoding {
  const [lightnessDepth = 1, aDepth = 1, bDepth = 1] = depths;
  const [
    lightnessRange = LIGHTNESS_RANGE,
    lightnessOffset = 0,
    aRange = A_RANGE,
    aOffset = 2 ** (aDepth - 1),
    bRange = B_RANGE,
    bOffset = 2 ** (bDepth - 2) + 2 ** (bDepth - 3),
    illuminant = D50_ILLUMINANT,
  ] = parameters ?? [];
  return {
    white: whitePoint(illuminant),
    decode: [
      ...decodePair(lightnessRange, lightnessOffset, lightnessDepth),
      ...decodePair(aRange, aOffset, aDepth),
      ...decodePair(bRange, bOffset, bDepth),
    ],
  };
}

function decodePair(range: number, offset: number, depth: number): [number, number] {
  const low = (-offset * range) / (2 ** depth - 1);
  return [low, low + range];
}

function whitePoint(illuminant: number): CielabEncoding['white'] {
  if (Math.floor(illuminant / PREFIX_SCALE) !== TEMPERATURE_PREFIX) {
    return ILLUMINANTS.get(illuminant) ?? D50_WHITE;
  }
  return daylightWhite(illuminant % PREFIX_SCALE);
}

function daylightWhite(temperature: number): CielabEncoding['white'] {
  const kelvin = Math.min(MAX_DAYLIGHT_KELVIN, Math.max(MIN_DAYLIGHT_KELVIN, temperature));
  const x =
    kelvin <= WARM_DAYLIGHT_KELVIN
      ? -4.607e9 / kelvin ** 3 + 2.9678e6 / kelvin ** 2 + 99.11 / kelvin + 0.244063
      : -2.0064e9 / kelvin ** 3 + 1.9018e6 / kelvin ** 2 + 247.48 / kelvin + 0.23704;
  const y = -3 * x * x + 2.87 * x - 0.275;
  return [x / y, 1, (1 - x - y) / y];
}
