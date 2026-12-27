import { ByteReader } from './byte-reader.ts';

type AdvanceWidths = (glyph: number) => number;

const HHEA_MIN_LENGTH = 36;
const HHEA_NUMBER_OF_METRICS_OFFSET = 34;
const METRIC_SIZE = 4;
const BEARING_SIZE = 2;

const zeroAdvance: AdvanceWidths = () => 0;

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
): AdvanceWidths {
  if (hmtx === undefined) return zeroAdvance;
  const declared =
    hhea === undefined || hhea.length < HHEA_MIN_LENGTH
      ? deduceNumberOfMetrics(hmtx.length, glyphCount)
      : new ByteReader(hhea).u16At(HHEA_NUMBER_OF_METRICS_OFFSET);
  const numberOfMetrics = Math.min(declared, Math.floor(hmtx.length / METRIC_SIZE));
  if (numberOfMetrics === 0) return zeroAdvance;
  const metrics = new ByteReader(hmtx);
  return (glyph: number): number => {
    if (!Number.isInteger(glyph) || glyph < 0 || glyph >= glyphCount) return 0;
    const metricIndex = glyph < numberOfMetrics ? glyph : numberOfMetrics - 1;
    return metrics.u16At(metricIndex * METRIC_SIZE);
  };
}
