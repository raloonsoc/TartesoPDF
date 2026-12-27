import type { CosDocument } from '../cos/document.ts';

type PageScope = {
  readonly report: (message: string) => void;
};

const scopes = new WeakMap<CosDocument, PageScope>();

export function runInPageScope(
  document: CosDocument,
  report: (message: string) => void,
  run: () => void,
): void {
  const previous = scopes.get(document);
  scopes.set(document, { report });
  try {
    run();
  } finally {
    if (previous === undefined) scopes.delete(document);
    else scopes.set(document, previous);
  }
}

export function pageScope(document: CosDocument): object {
  return scopes.get(document) ?? document;
}

export function reportPageProblem(document: CosDocument, message: string): void {
  scopes.get(document)?.report(message);
}
