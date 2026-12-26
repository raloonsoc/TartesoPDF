import { ByteReader } from './byte-reader.ts';

type AdvanceWidths = (glyph: number) => number;

const HHEA_MIN_LENGTH = 36;
const HHEA_NUMBER_OF_METRICS_OFFSET = 34;
const METRIC_SIZE = 4;

const zeroAdvance: AdvanceWidths = () => 0;

export function parseHorizontalMetrics(
  hhea: Uint8Array | undefined,
  hmtx: Uint8Array | undefined,
  glyphCount: number,
): AdvanceWidths {
  if (hhea === undefined || hmtx === undefined || hhea.length < HHEA_MIN_LENGTH) {
    return zeroAdvance;
  }
  const numberOfMetrics = new ByteReader(hhea).u16At(HHEA_NUMBER_OF_METRICS_OFFSET);
  if (numberOfMetrics === 0 || numberOfMetrics * METRIC_SIZE > hmtx.length) {
    return zeroAdvance;
  }
  const metrics = new ByteReader(hmtx);
  return (glyph: number): number => {
    if (!Number.isInteger(glyph) || glyph < 0 || glyph >= glyphCount) return 0;
    const metricIndex = glyph < numberOfMetrics ? glyph : numberOfMetrics - 1;
    return metrics.u16At(metricIndex * METRIC_SIZE);
  };
}
