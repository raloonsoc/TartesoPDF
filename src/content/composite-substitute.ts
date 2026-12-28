import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import type { CidCollection } from '../fonts/cid-unicode.ts';
import { extendWithCjk, resolveCjkFallback } from '../fonts/cjk-fallback.ts';
import { cjkStyleFromNames } from '../fonts/cjk-style.ts';
import { emboldeningFor } from '../fonts/cjk-weight.ts';
import { type PictographFont, resolvePictographs } from '../fonts/pictographs.ts';
import { resolveStandardFallback, type UnicodeFallbackFont } from '../fonts/standard-fonts.ts';
import { isArialName, provenArialOrder } from './arial-order.ts';
import type { CidMetrics } from './cid-metrics.ts';
import type { CidTextSource } from './cid-text.ts';

const FLAG_SERIF = 1 << 1;
const FLAG_FORCE_BOLD = 1 << 18;

export type CompositeSubstituteOptions = {
  readonly document: CosDocument;
  readonly names: readonly (string | undefined)[];
  readonly descriptor: PdfDictionary | undefined;
  readonly collection: CidCollection | undefined;
  readonly vertical: boolean;
  readonly embedded: boolean;
  readonly readable: boolean;
  readonly texts: CidTextSource;
  readonly metrics: CidMetrics;
  readonly glyphOrderKept: boolean;
};

export type CompositeSubstitute = {
  readonly substitute: () => UnicodeFallbackFont | undefined;
  readonly fallback: UnicodeFallbackFont | undefined;
  readonly pictographs: PictographFont | undefined;
  readonly unresolved: boolean;
};

function readValue(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): PdfObject | undefined {
  const entry = dictionary?.entries.get(key);
  return entry === undefined ? undefined : document.resolve(entry);
}

export function resolveCompositeSubstitute(
  options: CompositeSubstituteOptions,
): CompositeSubstitute {
  const { metrics, glyphOrderKept, names, readable, embedded, collection } = options;
  if (glyphOrderKept && !readable && !embedded && collection === undefined) {
    if (names.some(isArialName)) {
      const arial = resolveByText({ ...options, readable: true });
      const order = arial.fallback && provenArialOrder(arial.fallback, metrics);
      if (order !== undefined) {
        options.texts.useGlyphOrder(order);
        return { ...arial, unresolved: true };
      }
    }
  }
  return resolveByText(options);
}

function resolveByText(options: CompositeSubstituteOptions): CompositeSubstitute {
  const { document, descriptor, collection, vertical, readable, embedded } = options;
  const number = (key: string) => {
    const value = readValue(document, descriptor, key);
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  };
  const fontName = readValue(document, descriptor, 'FontName');
  const descriptorName =
    fontName !== null && typeof fontName === 'object' && fontName.kind === 'name'
      ? fontName.value
      : undefined;
  const names = [...options.names, descriptorName];
  const flags = number('Flags');
  const emboldening = () =>
    emboldeningFor({
      names,
      fontWeight: number('FontWeight'),
      stemV: number('StemV'),
      forceBold: flags !== undefined && (flags & FLAG_FORCE_BOLD) !== 0,
    });
  const flaggedStyle = flags !== undefined && (flags & FLAG_SERIF) !== 0 ? 'serif' : 'sans';
  const style = cjkStyleFromNames(names) ?? flaggedStyle;
  const cjkLook = () => ({ style, vertical, emboldening: emboldening() });
  const cjk = collection === undefined ? undefined : resolveCjkFallback(collection, cjkLook());
  const latin = () =>
    resolveStandardFallback({
      readable,
      names: options.names,
      descriptorName,
      flags,
      fontWeight: number('FontWeight'),
      italicAngle: number('ItalicAngle'),
      stemV: number('StemV'),
    });
  const extended = () =>
    readable
      ? extendWithCjk({
          latin: latin(),
          names,
          texts: () => options.texts.mappedTargets(),
          ...cjkLook(),
        })
      : latin();
  const substitute = () => cjk ?? (readable ? extended() : undefined);
  const pictographs = embedded ? undefined : resolvePictographs(names);
  if (embedded || pictographs !== undefined) {
    return { substitute, fallback: undefined, pictographs, unresolved: false };
  }
  const fallback = cjk ?? extended();
  const unresolved = cjk === undefined && (fallback === undefined || !readable);
  return { substitute, fallback, pictographs, unresolved };
}
