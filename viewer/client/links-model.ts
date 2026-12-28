import { type DisplayRect, type PageGeometry, pageRectToDisplay } from './page-geometry.ts';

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

export type PageLinkData = {
  readonly rect: LinkRect;
  readonly quad?: readonly LinkPoint[];
  readonly target: LinkTarget;
};

export type OutlineEntryData = {
  readonly title: string;
  readonly destination: LinkDestination | undefined;
  readonly children: readonly OutlineEntryData[];
};

export type PageLinksPayload = {
  readonly links: readonly PageLinkData[];
  readonly truncated: boolean;
};

export type OutlinePayload = {
  readonly entries: readonly OutlineEntryData[];
  readonly truncated: boolean;
};

export type LinkPlan =
  | { readonly kind: 'navigate'; readonly destination: LinkDestination }
  | { readonly kind: 'confirm-web'; readonly uri: string }
  | { readonly kind: 'ignored'; readonly reason: string };

export type LinkEffects = {
  navigate(destination: LinkDestination): void;
  confirm(uri: string): boolean;
  openExternal(uri: string): void;
};

const MAX_LINKS = 2000;
const MAX_OUTLINE_NODES = 10_000;
const MAX_OUTLINE_DEPTH = 64;
const MAX_TITLE_LENGTH = 1024;
const MAX_URI_LENGTH = 2048;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function parseOptionalNumber(
  record: Record<string, unknown>,
  key: string,
): number | undefined | null {
  if (!(key in record) || record[key] === undefined || record[key] === null) return undefined;
  const value = finiteNumber(record[key]);
  return value === undefined ? null : value;
}

export function parseDestination(value: unknown): LinkDestination | undefined {
  if (!isRecord(value) || !('pageIndex' in value)) return undefined;
  const pageIndex = value.pageIndex;
  if (typeof pageIndex !== 'number' || !Number.isInteger(pageIndex) || pageIndex < 0) {
    return undefined;
  }
  const left = parseOptionalNumber(value, 'left');
  const top = parseOptionalNumber(value, 'top');
  const zoom = parseOptionalNumber(value, 'zoom');
  const right = parseOptionalNumber(value, 'right');
  const bottom = parseOptionalNumber(value, 'bottom');
  if (left === null || top === null || zoom === null || right === null || bottom === null) {
    return undefined;
  }
  let kind: LinkDestinationFit | undefined;
  if ('kind' in value && value.kind !== undefined) {
    if (value.kind !== 'FitH' && value.kind !== 'FitV' && value.kind !== 'FitR') return undefined;
    kind = value.kind;
  }
  return {
    pageIndex,
    left,
    top,
    zoom,
    ...(kind !== undefined ? { kind } : {}),
    ...(right !== undefined ? { right } : {}),
    ...(bottom !== undefined ? { bottom } : {}),
  };
}

function parseRect(value: unknown): LinkRect | undefined {
  if (!isRecord(value)) return undefined;
  const left = 'left' in value ? finiteNumber(value.left) : undefined;
  const bottom = 'bottom' in value ? finiteNumber(value.bottom) : undefined;
  const right = 'right' in value ? finiteNumber(value.right) : undefined;
  const top = 'top' in value ? finiteNumber(value.top) : undefined;
  if (left === undefined || bottom === undefined || right === undefined || top === undefined) {
    return undefined;
  }
  if (right <= left || top <= bottom) return undefined;
  return { left, bottom, right, top };
}

function parseQuad(value: unknown): readonly LinkPoint[] | undefined {
  if (!Array.isArray(value) || value.length !== 4) return undefined;
  const points: LinkPoint[] = [];
  for (const item of value) {
    if (!isRecord(item)) return undefined;
    const x = 'x' in item ? finiteNumber(item.x) : undefined;
    const y = 'y' in item ? finiteNumber(item.y) : undefined;
    if (x === undefined || y === undefined) return undefined;
    points.push({ x, y });
  }
  return points;
}

function hasForbiddenUriCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function isValidWebUri(uri: string): boolean {
  if (uri.length === 0 || uri.length > MAX_URI_LENGTH) return false;
  if (hasForbiddenUriCharacter(uri)) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  return true;
}

function parseTarget(value: unknown): LinkTarget | undefined {
  if (!isRecord(value) || !('kind' in value)) return undefined;
  if (value.kind === 'internal') {
    const destination = 'destination' in value ? parseDestination(value.destination) : undefined;
    if (destination === undefined) {
      return { kind: 'unsupported', reason: 'Destino interno no válido' };
    }
    return { kind: 'internal', destination };
  }
  if (value.kind === 'web') {
    const uri = 'uri' in value && typeof value.uri === 'string' ? value.uri : '';
    if (!isValidWebUri(uri)) return { kind: 'unsupported', reason: 'Dirección web no permitida' };
    return { kind: 'web', uri };
  }
  if (value.kind === 'unsupported') {
    const reason =
      'reason' in value && typeof value.reason === 'string' && value.reason.length > 0
        ? value.reason.slice(0, 200)
        : 'Enlace no permitido';
    return { kind: 'unsupported', reason };
  }
  return undefined;
}

export function parsePageLinksPayload(value: unknown): PageLinksPayload {
  if (!isRecord(value) || !('links' in value) || !Array.isArray(value.links)) {
    return { links: [], truncated: false };
  }
  let truncated = 'truncated' in value && value.truncated === true;
  const links: PageLinkData[] = [];
  for (const item of value.links) {
    if (links.length >= MAX_LINKS) {
      truncated = true;
      break;
    }
    if (!isRecord(item)) continue;
    const rect = 'rect' in item ? parseRect(item.rect) : undefined;
    const target = 'target' in item ? parseTarget(item.target) : undefined;
    if (rect === undefined || target === undefined) continue;
    const quad = 'quad' in item ? parseQuad(item.quad) : undefined;
    links.push(quad === undefined ? { rect, target } : { rect, quad, target });
  }
  return { links, truncated };
}

export function parsePageLinksResponse(value: unknown): readonly PageLinkData[] {
  return parsePageLinksPayload(value).links;
}

export function parseOutlinePayload(value: unknown): OutlinePayload {
  if (!isRecord(value) || !('outline' in value)) return { entries: [], truncated: false };
  let count = 0;
  const parseLevel = (input: unknown, depth: number): OutlineEntryData[] => {
    if (!Array.isArray(input) || depth > MAX_OUTLINE_DEPTH) return [];
    const entries: OutlineEntryData[] = [];
    for (const item of input) {
      if (count >= MAX_OUTLINE_NODES) break;
      if (!isRecord(item)) continue;
      count += 1;
      const title =
        'title' in item && typeof item.title === 'string'
          ? item.title.slice(0, MAX_TITLE_LENGTH)
          : '';
      const destination = 'destination' in item ? parseDestination(item.destination) : undefined;
      const children = 'children' in item ? parseLevel(item.children, depth + 1) : [];
      entries.push({ title, destination, children });
    }
    return entries;
  };
  const truncated = 'truncated' in value && value.truncated === true;
  return { entries: parseLevel(value.outline, 0), truncated };
}

export function parseOutlineResponse(value: unknown): readonly OutlineEntryData[] {
  return parseOutlinePayload(value).entries;
}

export function planLinkAction(target: LinkTarget): LinkPlan {
  if (target.kind === 'internal') {
    if (!Number.isInteger(target.destination.pageIndex) || target.destination.pageIndex < 0) {
      return { kind: 'ignored', reason: 'Destino interno no válido' };
    }
    return { kind: 'navigate', destination: target.destination };
  }
  if (target.kind === 'web') {
    if (!isValidWebUri(target.uri)) {
      return { kind: 'ignored', reason: 'Dirección web no permitida' };
    }
    return { kind: 'confirm-web', uri: target.uri };
  }
  return { kind: 'ignored', reason: target.reason };
}

export function activateLink(target: LinkTarget, effects: LinkEffects): LinkPlan {
  const plan = planLinkAction(target);
  if (plan.kind === 'navigate') {
    effects.navigate(plan.destination);
  } else if (plan.kind === 'confirm-web') {
    if (effects.confirm(plan.uri)) effects.openExternal(plan.uri);
  }
  return plan;
}

export function linkDisplayRect(geometry: PageGeometry, rect: LinkRect): DisplayRect {
  return pageRectToDisplay(geometry, rect);
}

export function openExternalUrl(
  uri: string,
  opener: (url: string, target: string, features: string) => unknown,
): void {
  if (!isValidWebUri(uri)) return;
  opener(uri, '_blank', 'noopener,noreferrer');
}
