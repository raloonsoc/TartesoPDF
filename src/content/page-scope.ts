import type { CosDocument } from '../cos/document.ts';

type PageScope = {
  readonly report: (message: string) => void;
  readonly directCmyk: boolean;
  twin?: PageScope;
};

const scopes = new WeakMap<CosDocument, PageScope>();
const detached = new WeakMap<CosDocument, PageScope>();

export function runInPageScope(
  document: CosDocument,
  report: (message: string) => void,
  run: () => void,
): void {
  const previous = scopes.get(document);
  scopes.set(document, { report, directCmyk: false });
  try {
    run();
  } finally {
    if (previous === undefined) scopes.delete(document);
    else scopes.set(document, previous);
  }
}

export function runWithCmykConversion<Result>(
  document: CosDocument,
  directCmyk: boolean,
  run: () => Result,
): Result {
  const previous = scopes.get(document);
  if ((previous?.directCmyk ?? false) === directCmyk) return run();
  scopes.set(document, previous === undefined ? detachedDirectScope(document) : twinOf(previous));
  try {
    return run();
  } finally {
    if (previous === undefined) scopes.delete(document);
    else scopes.set(document, previous);
  }
}

function detachedDirectScope(document: CosDocument): PageScope {
  let scope = detached.get(document);
  if (scope === undefined) {
    scope = { report: () => {}, directCmyk: true };
    detached.set(document, scope);
  }
  return scope;
}

function twinOf(scope: PageScope): PageScope {
  scope.twin ??= { report: scope.report, directCmyk: !scope.directCmyk, twin: scope };
  return scope.twin;
}

export function usesDirectCmyk(document: CosDocument): boolean {
  return scopes.get(document)?.directCmyk === true;
}

export function pageScope(document: CosDocument): object {
  return scopes.get(document) ?? document;
}

export function reportPageProblem(document: CosDocument, message: string): void {
  scopes.get(document)?.report(message);
}
