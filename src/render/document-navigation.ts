import type { DestinationContext } from '../content/link-destination.ts';
import { readNamedDestinations, type NamedDestinations } from '../content/named-destinations.ts';
import { type OutlineEntry, readOutline } from '../content/outline.ts';
import {
  type PageLink,
  type PageLinksResult,
  readPageLinks,
  readPageLinksWithStatus,
} from '../content/page-links.ts';
import type { CosDocument } from '../cos/document.ts';
import type { Page, PageTree } from '../cos/page-tree.ts';
import type { PdfObject } from '../cos/objects.ts';

export type DocumentNavigation = {
  pageLinks(page: Page): readonly PageLink[];
  pageLinksWithStatus(page: Page): PageLinksResult;
  outline(): readonly OutlineEntry[];
};

export function createDocumentNavigation(
  document: CosDocument,
  pages: PageTree,
): DocumentNavigation {
  let named: NamedDestinations | undefined;
  const context: DestinationContext = {
    document,
    pageCount: pages.pageCount,
    resolvePageIndex(value: PdfObject): number | undefined {
      if (typeof value === 'number') {
        return Number.isInteger(value) && value >= 0 && value < pages.pageCount ? value : undefined;
      }
      if (typeof value === 'object' && value !== null && value.kind === 'reference') {
        return pages.indexOf(value);
      }
      return undefined;
    },
    namedDestinations(): NamedDestinations {
      named ??= readNamedDestinations(document);
      return named;
    },
  };
  return {
    pageLinks(page: Page): readonly PageLink[] {
      return readPageLinks(document, page, context);
    },
    pageLinksWithStatus(page: Page): PageLinksResult {
      return readPageLinksWithStatus(document, page, context);
    },
    outline(): readonly OutlineEntry[] {
      return readOutline(document, context);
    },
  };
}
