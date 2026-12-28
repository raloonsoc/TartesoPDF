import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { destinationBytesKey, type NamedDestinations } from './named-destinations.ts';

export type LinkDestinationFit = 'FitH' | 'FitV' | 'FitR';

export type LinkDestination = {
  readonly pageIndex: number;
  readonly left: number | undefined;
  readonly top: number | undefined;
  readonly zoom: number | undefined;
  readonly kind?: LinkDestinationFit;
  readonly right?: number | undefined;
  readonly bottom?: number | undefined;
};

export type DestinationContext = {
  readonly document: CosDocument;
  readonly pageCount: number;
  resolvePageIndex(value: PdfObject): number | undefined;
  namedDestinations(): NamedDestinations;
};

const MAX_DESTINATION_DEPTH = 8;
const MAX_DESTINATION_NAME_BYTES = 1024;
const MAX_DESTINATION_NAME_LENGTH = 256;
const DESTINATION_ITEM_WORK = 16;
const DESTINATION_ITEM_LIMIT = 6;

export function readDestination(
  value: PdfObject | undefined,
  context: DestinationContext,
): LinkDestination | undefined {
  return readDestinationDepth(value, context, 0, new Set<string>());
}

function readDestinationDepth(
  value: PdfObject | undefined,
  context: DestinationContext,
  depth: number,
  visited: Set<string>,
): LinkDestination | undefined {
  if (value === undefined || value === null || depth > MAX_DESTINATION_DEPTH) return undefined;
  context.document.chargeWork(DESTINATION_ITEM_WORK);
  const resolved = context.document.resolve(value);
  if (resolved === null || typeof resolved !== 'object') return undefined;
  if (resolved.kind === 'string') {
    const bytes = resolved.bytes;
    if (bytes.length === 0 || bytes.length > MAX_DESTINATION_NAME_BYTES) return undefined;
    context.document.chargeWork(bytes.length * 4);
    const byteKey = destinationBytesKey(bytes);
    const key = `s:${byteKey}`;
    if (visited.has(key)) return undefined;
    visited.add(key);
    const target = context.namedDestinations().strings.get(byteKey);
    if (target === undefined) return undefined;
    return readDestinationDepth(target, context, depth + 1, visited);
  }
  if (resolved.kind === 'name') {
    const name = resolved.value;
    if (name.length === 0 || name.length > MAX_DESTINATION_NAME_LENGTH) return undefined;
    const key = `n:${name}`;
    if (visited.has(key)) return undefined;
    visited.add(key);
    const target = context.namedDestinations().names.get(name);
    if (target === undefined) return undefined;
    return readDestinationDepth(target, context, depth + 1, visited);
  }
  if (resolved.kind === 'dictionary') {
    const dest = resolved.entries.get('D');
    if (dest === undefined) return undefined;
    return readDestinationDepth(dest, context, depth + 1, visited);
  }
  if (resolved.kind !== 'array') return undefined;
  const items = resolved.items;
  const pageObject = items[0];
  if (pageObject === undefined) return undefined;
  const pageIndex = destinationPageIndex(pageObject, context);
  if (pageIndex === undefined) return undefined;
  const kindObject = items[1];
  let kind = '';
  if (kindObject !== undefined) {
    const resolvedKind = context.document.resolve(kindObject);
    if (resolvedKind !== null && typeof resolvedKind === 'object' && resolvedKind.kind === 'name') {
      kind = resolvedKind.value;
    }
  }
  const coordinate = (index: number): number | undefined => coordinateAt(items, index, context);
  switch (kind) {
    case 'XYZ':
      return {
        pageIndex,
        left: coordinate(2),
        top: coordinate(3),
        zoom: coordinate(4),
      };
    case 'FitH':
    case 'FitBH':
      return {
        pageIndex,
        left: undefined,
        top: coordinate(2),
        zoom: undefined,
        kind: 'FitH',
      };
    case 'FitV':
    case 'FitBV':
      return {
        pageIndex,
        left: coordinate(2),
        top: undefined,
        zoom: undefined,
        kind: 'FitV',
      };
    case 'FitR':
      return {
        pageIndex,
        left: coordinate(2),
        top: coordinate(5),
        zoom: undefined,
        kind: 'FitR',
        right: coordinate(4),
        bottom: coordinate(3),
      };
    default:
      return { pageIndex, left: undefined, top: undefined, zoom: undefined };
  }
}

function destinationPageIndex(
  pageObject: PdfObject,
  context: DestinationContext,
): number | undefined {
  if (typeof pageObject === 'number') {
    if (Number.isInteger(pageObject) && pageObject >= 0 && pageObject < context.pageCount) {
      return pageObject;
    }
    return undefined;
  }
  return context.resolvePageIndex(pageObject);
}

function coordinateAt(
  items: readonly PdfObject[],
  index: number,
  context: DestinationContext,
): number | undefined {
  if (index >= DESTINATION_ITEM_LIMIT) return undefined;
  const item = items[index];
  if (item === undefined) return undefined;
  const value = context.document.resolve(item);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
