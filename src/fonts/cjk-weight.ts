import { compactFontName } from './font-family.ts';

const REGULAR_WEIGHT = 400;
const BOLD_WEIGHT = 700;
const BLACK_WEIGHT = 900;
const MIN_WEIGHT = 1;
const MAX_WEIGHT = 1000;
const BOLD_STROKE_PER_WEIGHT = 0.045 / (BLACK_WEIGHT - REGULAR_WEIGHT);
const THIN_STROKE_PER_WEIGHT = 0.0001;
const MAX_THINNING = 0.025;
const MAX_SERIF_THINNING = 0.012;

const STEM_WEIGHTS: readonly (readonly [number, number])[] = [
  [100, REGULAR_WEIGHT],
  [130, BOLD_WEIGHT],
  [170, BLACK_WEIGHT],
];

const NAME_WEIGHTS: readonly (readonly [string, number])[] = [
  ['extrabold', 800],
  ['ultrabold', 800],
  ['semibold', 600],
  ['demibold', 600],
  ['extralight', 200],
  ['ultralight', 200],
  ['demilight', 350],
  ['hairline', 100],
  ['thin', 100],
  ['light', 300],
  ['medium', 500],
  ['black', BLACK_WEIGHT],
  ['heavy', BLACK_WEIGHT],
  ['bold', BOLD_WEIGHT],
];

export type WeightRequest = {
  readonly names: readonly (string | undefined)[];
  readonly fontWeight: number | undefined;
  readonly stemV: number | undefined;
  readonly forceBold: boolean;
};

function weightFromNames(names: readonly (string | undefined)[]): number | undefined {
  for (const name of names) {
    if (name === undefined) continue;
    const compact = compactFontName(name);
    const found = NAME_WEIGHTS.find(([word]) => compact.includes(word));
    if (found !== undefined) return found[1];
  }
  return undefined;
}

function weightFromStem(stem: number | undefined): number | undefined {
  if (stem === undefined || !(stem > 0)) return undefined;
  let [previousStem, previousWeight] = STEM_WEIGHTS[0] ?? [0, REGULAR_WEIGHT];
  if (stem <= previousStem) return previousWeight;
  for (const [nextStem, nextWeight] of STEM_WEIGHTS) {
    if (stem <= nextStem) {
      const share = (stem - previousStem) / (nextStem - previousStem || 1);
      return previousWeight + share * (nextWeight - previousWeight);
    }
    previousStem = nextStem;
    previousWeight = nextWeight;
  }
  return previousWeight;
}

function requestedWeight(request: WeightRequest): number {
  const declared =
    request.fontWeight !== undefined &&
    request.fontWeight >= MIN_WEIGHT &&
    request.fontWeight <= MAX_WEIGHT
      ? request.fontWeight
      : undefined;
  const named = weightFromNames(request.names);
  let weight = declared ?? named ?? weightFromStem(request.stemV) ?? REGULAR_WEIGHT;
  if (named !== undefined && named > REGULAR_WEIGHT) weight = Math.max(weight, named);
  if (request.forceBold) weight = Math.max(weight, BOLD_WEIGHT);
  return weight;
}

export function emboldeningFor(request: WeightRequest): number {
  const difference = requestedWeight(request) - REGULAR_WEIGHT;
  if (difference >= 0) return difference * BOLD_STROKE_PER_WEIGHT;
  return Math.max(-MAX_THINNING, difference * THIN_STROKE_PER_WEIGHT);
}

export function serifEmboldening(emboldening: number): number {
  return Math.max(-MAX_SERIF_THINNING, emboldening);
}
