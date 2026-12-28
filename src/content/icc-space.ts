import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { adaptationToSrgb, encodeSrgb, multiply3, type WhitePoint } from './cie-color.ts';
import { type ColorSpace, DEVICE_GRAY, DEVICE_RGB, unitRanges } from './color-space.ts';
import { readOptionalEntry } from './color-space-entries.ts';
import type { Curve } from './icc-curve.ts';
import { type IccProfile, parseIccProfile } from './icc-profile.ts';
import { pageScope, reportPageProblem } from './page-scope.ts';
import type { ProfileTransform } from './profile-transform.ts';

const MAX_PROFILE_BYTES = 4 * 1024 * 1024;
const MAX_PROFILES_PER_PAGE = 64;
const MAX_CACHED_PROFILE_BYTES = 16 * 1024 * 1024;
const CACHED_PROFILE_OVERHEAD_BYTES = 1024;
const PROFILE_WORK = 1 << 16;
const D50_WHITE: WhitePoint = [0.9642, 1, 0.8249];
const SRGB_D50_PRIMARIES: readonly number[] = [
  0.43607, 0.38515, 0.14307, 0.22249, 0.71687, 0.06061, 0.01392, 0.0971, 0.7141,
];
const SRGB_PRIMARY_TOLERANCE = 1e-3;
const SRGB_CURVE_TOLERANCE_LEVELS = 1;
const BYTE_MAX = 255;

type Outcome =
  | {
      readonly kind: 'transform';
      readonly profile: ProfileTransform;
      readonly retainedBytes: number;
    }
  | { readonly kind: 'srgb' | 'unused' }
  | { readonly kind: 'failed'; readonly problem: string };

type PageProfiles = {
  limitReported: boolean;
  readonly outcomes: Map<PdfStream, Outcome>;
};

type DocumentProfiles = {
  bytes: number;
  readonly outcomes: Map<PdfStream, Outcome>;
};

const documents = new WeakMap<CosDocument, DocumentProfiles>();
const pages = new WeakMap<object, PageProfiles>();

export function iccColorSpace(
  document: CosDocument,
  profile: PdfObject,
  dictionary: PdfDictionary,
  alternate: ColorSpace,
): ColorSpace {
  const components = alternate.components;
  const declared = readOptionalEntry(document, dictionary, 'Range', components * 2);
  const range = declared === undefined ? undefined : Float64Array.from(declared);
  const fallback: ColorSpace = {
    kind: 'icc',
    components,
    ranges: range ?? alternate.ranges,
    alternate,
    clipped: new Float64Array(components),
  };
  if (components !== 1 && components !== 3) return fallback;
  if (profile === null || typeof profile !== 'object' || profile.kind !== 'stream') return fallback;
  const outcome = readOutcome(document, profile, components);
  if (outcome.kind !== 'transform' && outcome.kind !== 'srgb') return fallback;
  const ranges = range ?? unitRanges(components);
  if (outcome.kind === 'transform') {
    return { kind: 'profile', components, ranges, profile: outcome.profile };
  }
  return {
    kind: 'icc',
    components,
    ranges,
    alternate: components === 1 ? DEVICE_GRAY : DEVICE_RGB,
    clipped: new Float64Array(components),
  };
}

function readOutcome(document: CosDocument, stream: PdfStream, components: number): Outcome {
  const page = pageProfiles(document);
  const known = page.outcomes.get(stream);
  if (known !== undefined) return known;
  if (page.outcomes.size >= MAX_PROFILES_PER_PAGE) {
    if (!page.limitReported) {
      page.limitReported = true;
      reportPageProblem(
        document,
        `La página supera el tope de ${MAX_PROFILES_PER_PAGE} perfiles ICC: el resto no se aplica`,
      );
    }
    return { kind: 'unused' };
  }
  const outcome = cachedOutcome(document, stream, components);
  page.outcomes.set(stream, outcome);
  if (outcome.kind === 'failed') reportPageProblem(document, outcome.problem);
  return outcome;
}

function pageProfiles(document: CosDocument): PageProfiles {
  const scope = pageScope(document);
  let page = pages.get(scope);
  if (page === undefined) {
    page = { limitReported: false, outcomes: new Map() };
    pages.set(scope, page);
  }
  return page;
}

function cachedOutcome(document: CosDocument, stream: PdfStream, components: number): Outcome {
  let cache = documents.get(document);
  if (cache === undefined) {
    cache = { bytes: 0, outcomes: new Map() };
    documents.set(document, cache);
  }
  const known = cache.outcomes.get(stream);
  if (known !== undefined) return known;
  const outcome = loadProfile(document, stream, components);
  const retained = outcome.kind === 'transform' ? outcome.retainedBytes : 0;
  const bytes = CACHED_PROFILE_OVERHEAD_BYTES + retained;
  if (cache.bytes + bytes > MAX_CACHED_PROFILE_BYTES) {
    cache.outcomes.clear();
    cache.bytes = 0;
  }
  cache.outcomes.set(stream, outcome);
  cache.bytes += bytes;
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
  const { curves, retainedBytes } = profile;
  const srgbCurves = curves.every(isSrgbCurve);
  if (profile.kind === 'gray') {
    if (srgbCurves) return { kind: 'srgb' };
    return { kind: 'transform', profile: { curves, matrix: undefined }, retainedBytes };
  }
  const srgbPrimaries = profile.primaries.every(
    (value, index) => Math.abs(value - (SRGB_D50_PRIMARIES[index] ?? 0)) <= SRGB_PRIMARY_TOLERANCE,
  );
  if (srgbCurves && srgbPrimaries) return { kind: 'srgb' };
  const matrix = multiply3(adaptationToSrgb(D50_WHITE), profile.primaries);
  return { kind: 'transform', profile: { curves, matrix }, retainedBytes };
}

function isSrgbCurve(curve: Curve): boolean {
  for (let level = 0; level <= BYTE_MAX; level++) {
    const encoded = encodeSrgb(curve(level / BYTE_MAX)) * BYTE_MAX;
    if (Math.abs(encoded - level) > SRGB_CURVE_TOLERANCE_LEVELS) return false;
  }
  return true;
}
