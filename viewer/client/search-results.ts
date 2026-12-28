import type { SearchMatch } from './text-layout.ts';

export type MergedPageResults = {
  readonly accepted: readonly SearchMatch[];
  readonly truncated: boolean;
};

export function mergePageResults(
  existingCount: number,
  matches: readonly SearchMatch[],
  maxResults: number,
): MergedPageResults {
  const accepted: SearchMatch[] = [];
  for (const match of matches) {
    if (existingCount + accepted.length >= maxResults) {
      return { accepted, truncated: true };
    }
    accepted.push(match);
  }
  return { accepted, truncated: false };
}
