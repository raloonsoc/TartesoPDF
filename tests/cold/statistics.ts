import { median, worst } from '../arena/report.ts';

export type Spread = {
  readonly median: number;
  readonly worst: number;
  readonly interquartile: number;
};

const LOWER_QUARTILE = 0.25;
const UPPER_QUARTILE = 0.75;

function quantile(sorted: readonly number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const below = sorted[Math.floor(position)] ?? Number.NaN;
  const above = sorted[Math.ceil(position)] ?? Number.NaN;
  return below + (above - below) * (position - Math.floor(position));
}

export function spread(values: readonly number[]): Spread | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((left, right) => left - right);
  return {
    median: median(sorted),
    worst: worst(sorted),
    interquartile: quantile(sorted, UPPER_QUARTILE) - quantile(sorted, LOWER_QUARTILE),
  };
}
