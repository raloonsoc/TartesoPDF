import { ByteReader } from './byte-reader.ts';

export type AdvanceWidths = (glyph: number) => number | undefined;

const HHEA_MIN_LENGTH = 36;
const HHEA_NUMBER_OF_METRICS_OFFSET = 34;
const METRIC_SIZE = 4;
const BEARING_SIZE = 2;

function deduceNumberOfMetrics(length: number, glyphCount: number): number {
  const fromBearings = (length - glyphCount * BEARING_SIZE) / (METRIC_SIZE - BEARING_SIZE);
  if (Number.isInteger(fromBearings) && fromBearings >= 1 && fromBearings <= glyphCount) {
    return fromBearings;
  }
  return glyphCount;
}

export function parseHorizontalMetrics(
  hhea: Uint8Array | undefined,
  hmtx: Uint8Array | undefined,
  glyphCount: number,
): AdvanceWidths | undefined {
  if (hmtx === undefined) return undefined;
  const declared =
    hhea === undefined || hhea.length < HHEA_MIN_LENGTH
      ? deduceNumberOfMetrics(hmtx.length, glyphCount)
      : new ByteReader(hhea).u16At(HHEA_NUMBER_OF_METRICS_OFFSET);
  const numberOfMetrics = Math.min(declared, Math.floor(hmtx.length / METRIC_SIZE));
  if (numberOfMetrics === 0) return undefined;
  const metrics = new ByteReader(hmtx);
  return (glyph: number): number | undefined => {
    if (!Number.isInteger(glyph) || glyph < 0 || glyph >= glyphCount) return undefined;
    const metricIndex = glyph < numberOfMetrics ? glyph : numberOfMetrics - 1;
    return metrics.u16At(metricIndex * METRIC_SIZE);
  };
}
