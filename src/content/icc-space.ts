import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { adaptationToSrgb, encodeSrgb, multiply3, type WhitePoint } from './cie-color.ts';
import { type ColorSpace, DEVICE_GRAY, DEVICE_RGB } from './color-space.ts';
import { readOptionalEntry } from './color-space-entries.ts';
import { CURVE_SAMPLES, interpolate } from './icc-curve.ts';
import { type IccProfile, parseIccProfile } from './icc-profile.ts';
import type { ProfileTransform } from './profile-transform.ts';

const MAX_PROFILE_BYTES = 4 * 1024 * 1024;
const MAX_PROFILES_PER_PAGE = 64;
const PROFILE_WORK = 1 << 16;
const D50_WHITE: WhitePoint = [0.9642, 1, 0.8249];
const SRGB_D50_PRIMARIES: readonly number[] = [
  0.43607, 0.38515, 0.14307, 0.22249, 0.71687, 0.06061, 0.01392, 0.0971, 0.7141,
];
const SRGB_PRIMARY_TOLERANCE = 1e-3;
const SRGB_CURVE_TOLERANCE_LEVELS = 1;
const BYTE_MAX = 255;

type Outcome =
  | { readonly kind: 'transform'; readonly profile: ProfileTransform }
  | { readonly kind: 'srgb' | 'unused' }
  | { readonly kind: 'failed'; readonly problem: string };

type PageProfiles = {
  read: number;
  limitReported: boolean;
  readonly reported: Set<PdfStream>;
};

const outcomes = new WeakMap<PdfStream, Outcome>();
const pages = new WeakMap<object, PageProfiles>();

export function iccColorSpace(
  document: CosDocument,
  profile: PdfObject,
  dictionary: PdfDictionary,
  alternate: ColorSpace,
): ColorSpace {
  const components = alternate.components;
  const range = readOptionalEntry(document, dictionary, 'Range', components * 2);
  const ranges = range === undefined ? alternate.ranges : Float64Array.from(range);
  const fallback: ColorSpace = {
    kind: 'icc',
    components,
    ranges,
    alternate,
    clipped: new Float64Array(components),
  };
  if (components !== 1 && components !== 3) return fallback;
  if (profile === null || typeof profile !== 'object' || profile.kind !== 'stream') return fallback;
  const outcome = readOutcome(document, profile, components);
  if (outcome.kind === 'transform') {
    return { kind: 'profile', components, ranges, profile: outcome.profile };
  }
  if (outcome.kind !== 'srgb') return fallback;
  return { ...fallback, alternate: components === 1 ? DEVICE_GRAY : DEVICE_RGB };
}

function readOutcome(document: CosDocument, stream: PdfStream, components: number): Outcome {
  const scope = document.pageScope ?? document;
  let page = pages.get(scope);
  if (page === undefined) {
    page = { read: 0, limitReported: false, reported: new Set() };
    pages.set(scope, page);
  }
  let outcome = outcomes.get(stream);
  if (outcome === undefined) {
    if (page.read >= MAX_PROFILES_PER_PAGE) {
      if (!page.limitReported) {
        page.limitReported = true;
        document.reportProblem(
          `La página supera el tope de ${MAX_PROFILES_PER_PAGE} perfiles ICC: el resto no se aplica`,
        );
      }
      return { kind: 'unused' };
    }
    page.read += 1;
    outcome = loadProfile(document, stream, components);
    outcomes.set(stream, outcome);
  }
  if (outcome.kind === 'failed' && !page.reported.has(stream)) {
    page.reported.add(stream);
    document.reportProblem(outcome.problem);
  }
  return outcome;
}

function loadProfile(document: CosDocument, stream: PdfStream, components: number): Outcome {
  try {
    document.chargeWork(PROFILE_WORK);
    const bytes = document.readStream(stream, MAX_PROFILE_BYTES);
    return classify(parseIccProfile(bytes, components));
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return {
      kind: 'failed',
      problem: `Perfil ICC no aplicado, se usa el espacio alternativo: ${error.message}`,
    };
  }
}

function classify(profile: IccProfile): Outcome {
  if (profile.kind === 'unused') return { kind: 'unused' };
  const srgbCurves = hasSrgbCurves(profile.curves);
  if (profile.kind === 'gray') {
    if (srgbCurves) return { kind: 'srgb' };
    return { kind: 'transform', profile: { curves: profile.curves, matrix: undefined } };
  }
  const srgbPrimaries = profile.primaries.every(
    (value, index) => Math.abs(value - (SRGB_D50_PRIMARIES[index] ?? 0)) <= SRGB_PRIMARY_TOLERANCE,
  );
  if (srgbCurves && srgbPrimaries) return { kind: 'srgb' };
  const matrix = multiply3(adaptationToSrgb(D50_WHITE), profile.primaries);
  return { kind: 'transform', profile: { curves: profile.curves, matrix } };
}

function hasSrgbCurves(curves: Float32Array): boolean {
  for (let start = 0; start < curves.length; start += CURVE_SAMPLES) {
    for (let level = 0; level <= BYTE_MAX; level++) {
      const linear = interpolate(curves, start, CURVE_SAMPLES, level / BYTE_MAX);
      if (Math.abs(encodeSrgb(linear) * BYTE_MAX - level) > SRGB_CURVE_TOLERANCE_LEVELS) {
        return false;
      }
    }
  }
  return true;
}
