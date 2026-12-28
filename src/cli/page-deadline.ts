const PAGE_MILLISECONDS = 84_000;
const PROCESS_BUDGET_MILLISECONDS = 86_000;
const MIN_PAGE_MILLISECONDS = 1000;

export function pageDeadline(elapsedMilliseconds: number): { readonly maxMilliseconds: number } {
  const remaining = Math.max(
    MIN_PAGE_MILLISECONDS,
    PROCESS_BUDGET_MILLISECONDS - elapsedMilliseconds,
  );
  return { maxMilliseconds: Math.min(PAGE_MILLISECONDS, remaining) };
}
