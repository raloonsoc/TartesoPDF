import { PageError, type OpenedDocument } from '../../src/render/open-document.ts';
import type { WorkerOperation } from '../worker-protocol.ts';

function linksPage(payload: unknown): number {
  if (typeof payload !== 'object' || payload === null) {
    throw new PageError('Petición de enlaces no válida');
  }
  if (
    !('page' in payload) ||
    typeof payload.page !== 'number' ||
    !Number.isInteger(payload.page) ||
    payload.page < 0
  ) {
    throw new PageError('Petición de enlaces no válida');
  }
  return payload.page;
}

function runLinks(document: OpenedDocument, payload: unknown): unknown {
  return document.pageLinksWithStatus(linksPage(payload));
}

function runOutline(document: OpenedDocument, _payload: unknown): unknown {
  return document.outline();
}

export const operations: readonly WorkerOperation[] = [
  { name: 'links', run: runLinks },
  { name: 'outline', run: runOutline },
];
