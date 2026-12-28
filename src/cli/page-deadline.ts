import type { PageLimits } from '../cos/budget.ts';

const PAGE_MILLISECONDS = 38_000;
const FUNCTION_PAGE_MILLISECONDS = 84_000;
const PROCESS_BUDGET_MILLISECONDS = 86_000;
const MIN_PAGE_MILLISECONDS = 1000;

type PageDeadlines = Required<Pick<PageLimits, 'maxMilliseconds' | 'maxFunctionMilliseconds'>>;

export function pageDeadlines(elapsedMilliseconds: number): PageDeadlines {
  const remaining = Math.max(
    MIN_PAGE_MILLISECONDS,
    PROCESS_BUDGET_MILLISECONDS - elapsedMilliseconds,
  );
  return {
    maxMilliseconds: Math.min(PAGE_MILLISECONDS, remaining),
    maxFunctionMilliseconds: Math.min(FUNCTION_PAGE_MILLISECONDS, remaining),
  };
}
