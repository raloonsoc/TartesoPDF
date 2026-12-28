import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { hasAnnotationFlag, HIDDEN_OR_NO_VIEW_FLAGS } from './annotation-flags.ts';
import { arrayItems, nameEntry, numberList, resolveEntry } from './annotation-values.ts';
import {
  type DestinationContext,
  type LinkDestination,
  readDestination,
} from './link-destination.ts';
import {
  createOptionalContent,
  isContentVisible,
  type OptionalContentContext,
} from './optional-content.ts';
import { createProblemRecorder } from './problem-report.ts';
import { decodeTextString } from './text-string.ts';

export type LinkRect = {
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly top: number;
};

export type LinkTarget =
  | { readonly kind: 'internal'; readonly destination: LinkDestination }
  | { readonly kind: 'web'; readonly uri: string }
  | { readonly kind: 'unsupported'; readonly reason: string };

export type LinkPoint = {
  readonly x: number;
  readonly y: number;
};

export type PageLink = {
  readonly rect: LinkRect;
  readonly quad?: readonly LinkPoint[];
  readonly target: LinkTarget;
};

export type PageLinksResult = {
  readonly links: readonly PageLink[];
  readonly truncated: boolean;
};

const MAX_ANNOTATIONS_PER_PAGE = 10_000;
const MAX_LINKS_PER_PAGE = 2000;
const ANNOTATION_WORK = 64;
const MAX_URI_BYTES = 4096;
const MAX_URI_LENGTH = 2048;
const RECT_NUMBERS = 4;
const RECT_LIMIT = 5;
const QUAD_NUMBERS = 8;
const MAX_QUADS_PER_LINK = 256;
const RECT_EPSILON = 0.01;

export function readPageLinks(
  document: CosDocument,
  page: Page,
  context: DestinationContext,
): readonly PageLink[] {
  return readPageLinksWithStatus(document, page, context).links;
}

export function readPageLinksWithStatus(
  document: CosDocument,
  page: Page,
  context: DestinationContext,
): PageLinksResult {
  let annotations: readonly PdfObject[];
  let truncated = false;
  try {
    const value = document.resolve(page.dictionary.entries.get('Annots') ?? null);
    if (value === null || typeof value !== 'object' || value.kind !== 'array') {
      return { links: [], truncated: false };
    }
    truncated = value.items.length > MAX_ANNOTATIONS_PER_PAGE;
    annotations = value.items.slice(0, MAX_ANNOTATIONS_PER_PAGE);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return { links: [], truncated: false };
  }
  const links: PageLink[] = [];
  const optional: OptionalContentContext = {
    document,
    recorder: createProblemRecorder(),
    optionalContent: createOptionalContent(),
  };
  for (const item of annotations) {
    document.chargeWork(ANNOTATION_WORK);
    try {
      const annotation = readAnnotationLinks(document, item, context, optional);
      if (annotation.truncated) truncated = true;
      if (annotation.links.length === 0) continue;
      const remaining = MAX_LINKS_PER_PAGE - links.length;
      if (annotation.links.length > remaining) {
        for (let index = 0; index < remaining; index += 1) {
          const link = annotation.links[index];
          if (link !== undefined) links.push(link);
        }
        truncated = true;
        break;
      }
      for (const link of annotation.links) links.push(link);
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
    }
  }
  return { links, truncated };
}

type AnnotationLinks = {
  readonly links: readonly PageLink[];
  readonly truncated: boolean;
};

function readAnnotationLinks(
  document: CosDocument,
  item: PdfObject,
  context: DestinationContext,
  optional: OptionalContentContext,
): AnnotationLinks {
  const annotation = asDictionary(document.resolve(item));
  if (annotation === undefined) return { links: [], truncated: false };
  if (nameEntry(document, annotation, 'Subtype') !== 'Link') return { links: [], truncated: false };
  if (hasAnnotationFlag(document, annotation, HIDDEN_OR_NO_VIEW_FLAGS)) {
    return { links: [], truncated: false };
  }
  if (!isLinkContentVisible(document, annotation, optional)) {
    return { links: [], truncated: false };
  }
  const areaResult = readLinkArea(document, annotation);
  const target = readLinkTarget(document, annotation, context);
  if (target === undefined || areaResult.areas.length === 0) {
    return { links: [], truncated: areaResult.truncated };
  }
  const links: PageLink[] = [];
  for (const area of areaResult.areas) {
    links.push(
      area.quad === undefined
        ? { rect: area.rect, target }
        : { rect: area.rect, quad: area.quad, target },
    );
  }
  return { links, truncated: areaResult.truncated };
}

function isLinkContentVisible(
  document: CosDocument,
  annotation: PdfDictionary,
  optional: OptionalContentContext,
): boolean {
  const membership = annotation.entries.get('OC');
  if (membership === undefined) return true;
  const content = asDictionary(document.resolve(membership));
  return content === undefined || isContentVisible(optional, content);
}

function readLinkTarget(
  document: CosDocument,
  annotation: PdfDictionary,
  context: DestinationContext,
): LinkTarget | undefined {
  const action = annotation.entries.get('A');
  if (action !== undefined && action !== null) {
    return readAction(document, action, context);
  }
  const destinationEntry = annotation.entries.get('Dest');
  if (destinationEntry === undefined || destinationEntry === null) return undefined;
  const destination = readDestinationSafely(destinationEntry, context);
  if (destination === undefined) {
    return { kind: 'unsupported', reason: 'Destino interno no válido' };
  }
  return { kind: 'internal', destination };
}

type LinkArea = {
  readonly rect: LinkRect;
  readonly quad?: readonly LinkPoint[];
};

function quadWithinRect(quad: readonly LinkPoint[], rect: LinkRect): boolean {
  for (const point of quad) {
    if (
      point.x < rect.left - RECT_EPSILON ||
      point.x > rect.right + RECT_EPSILON ||
      point.y < rect.bottom - RECT_EPSILON ||
      point.y > rect.top + RECT_EPSILON
    ) {
      return false;
    }
  }
  return true;
}

type LinkAreaResult = {
  readonly areas: readonly LinkArea[];
  readonly truncated: boolean;
};

function readLinkArea(document: CosDocument, annotation: PdfDictionary): LinkAreaResult {
  const rect = readLinkRect(document, annotation);
  const quadResult = readQuadAreas(document, annotation);
  if (quadResult.areas.length > 0) {
    if (rect === undefined) return quadResult;
    const fits = quadResult.areas.every(
      (area) => area.quad !== undefined && quadWithinRect(area.quad, rect),
    );
    return {
      areas: fits ? quadResult.areas : [{ rect }],
      truncated: quadResult.truncated,
    };
  }
  return {
    areas: rect === undefined ? [] : [{ rect }],
    truncated: quadResult.truncated,
  };
}

function readQuadAreas(document: CosDocument, annotation: PdfDictionary): LinkAreaResult {
  const entry = annotation.entries.get('QuadPoints');
  if (entry === undefined || entry === null) return { areas: [], truncated: false };
  const items = arrayItems(document, entry);
  const truncated = items !== undefined && items.length > MAX_QUADS_PER_LINK * QUAD_NUMBERS;
  const numbers = numberList(document, entry, MAX_QUADS_PER_LINK * QUAD_NUMBERS);
  if (numbers === undefined) return { areas: [], truncated };
  const areas: LinkArea[] = [];
  for (
    let offset = 0;
    offset + QUAD_NUMBERS <= numbers.length && areas.length < MAX_QUADS_PER_LINK;
    offset += QUAD_NUMBERS
  ) {
    let left = Number.POSITIVE_INFINITY;
    let bottom = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let top = Number.NEGATIVE_INFINITY;
    const quad: LinkPoint[] = [];
    for (let point = 0; point < 4; point += 1) {
      const x = numbers[offset + point * 2];
      const y = numbers[offset + point * 2 + 1];
      if (x === undefined || y === undefined) continue;
      quad.push({ x, y });
      left = Math.min(left, x);
      bottom = Math.min(bottom, y);
      right = Math.max(right, x);
      top = Math.max(top, y);
    }
    if (quad.length === 4 && right > left && top > bottom) {
      areas.push({ rect: { left, bottom, right, top }, quad });
    }
  }
  return { areas, truncated };
}

function readLinkRect(document: CosDocument, annotation: PdfDictionary): LinkRect | undefined {
  const numbers = numberList(document, annotation.entries.get('Rect') ?? null, RECT_LIMIT);
  if (numbers === undefined || numbers.length !== RECT_NUMBERS) return undefined;
  const [x1, y1, x2, y2] = numbers;
  if (x1 === undefined || y1 === undefined || x2 === undefined || y2 === undefined) {
    return undefined;
  }
  const left = Math.min(x1, x2);
  const bottom = Math.min(y1, y2);
  const right = Math.max(x1, x2);
  const top = Math.max(y1, y2);
  if (!(right > left) || !(top > bottom)) return undefined;
  return { left, bottom, right, top };
}

function readAction(
  document: CosDocument,
  actionObject: PdfObject,
  context: DestinationContext,
): LinkTarget {
  const action = asDictionary(document.resolve(actionObject));
  if (action === undefined) {
    return { kind: 'unsupported', reason: 'Acción no válida' };
  }
  const type = nameEntry(document, action, 'S');
  if (type === 'GoTo') {
    const dest = action.entries.get('D');
    if (dest === undefined || dest === null) {
      return { kind: 'unsupported', reason: 'Destino interno no válido' };
    }
    const destination = readDestinationSafely(dest, context);
    if (destination === undefined) {
      return { kind: 'unsupported', reason: 'Destino interno no válido' };
    }
    return { kind: 'internal', destination };
  }
  if (type === 'URI') {
    const uri = readWebUri(document, resolveEntry(document, action, 'URI'));
    if (uri === undefined) {
      return { kind: 'unsupported', reason: 'Dirección web no permitida' };
    }
    return { kind: 'web', uri };
  }
  if (type === 'Launch') {
    return { kind: 'unsupported', reason: 'No se permite lanzar programas' };
  }
  return { kind: 'unsupported', reason: 'Acción no permitida' };
}

function readDestinationSafely(
  value: PdfObject,
  context: DestinationContext,
): LinkDestination | undefined {
  try {
    return readDestination(value, context);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return undefined;
  }
}

function readWebUri(document: CosDocument, value: PdfObject): string | undefined {
  if (value === null || typeof value !== 'object' || value.kind !== 'string') return undefined;
  if (value.bytes.length > MAX_URI_BYTES) return undefined;
  document.chargeWork(value.bytes.length * 8);
  const text = decodeTextString(value.bytes);
  if (text.length > MAX_URI_LENGTH) return undefined;
  if (hasForbiddenUriCharacter(text)) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  if (url.href.length > MAX_URI_LENGTH) return undefined;
  return url.href;
}

function hasForbiddenUriCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}
