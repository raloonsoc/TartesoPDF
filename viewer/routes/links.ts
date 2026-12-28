import { PageError } from '../../src/render/open-document.ts';
import { DocumentClosedError, EngineBusyError, EngineTimeoutError } from '../engine-pool.ts';
import type { FeatureRouteContext, FeatureRouteHandler } from '../server.ts';

const MAX_LINKS_RESPONSE_BYTES = 256 * 1024;
const MAX_OUTLINE_RESPONSE_BYTES = 256 * 1024;
const encoder = new TextEncoder();

type OutlineLimit = {
  readonly entries: readonly unknown[];
  readonly truncated: boolean;
};

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function jsonBody(status: number, body: string): Response {
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function limitedLinksResponse(
  page: number,
  links: readonly unknown[],
  truncatedBySource: boolean,
): Response {
  const prefix = `{"page":${page},"links":[`;
  const suffixFor = (truncated: boolean): string => `],"truncated":${truncated}}`;
  const fragments: string[] = [];
  let bytes = encoder.encode(prefix).byteLength;
  let truncated = truncatedBySource;
  for (let index = 0; index < links.length; index += 1) {
    const serialized = JSON.stringify(links[index] ?? null);
    const itemBytes = encoder.encode(serialized).byteLength;
    const separator = fragments.length > 0 ? 1 : 0;
    const remaining = index + 1 < links.length || truncatedBySource;
    const suffixBytes = encoder.encode(suffixFor(remaining)).byteLength;
    if (bytes + separator + itemBytes + suffixBytes > MAX_LINKS_RESPONSE_BYTES) {
      truncated = true;
      break;
    }
    fragments.push(serialized);
    bytes += separator + itemBytes;
  }
  if (fragments.length < links.length) truncated = true;
  const body = `${prefix}${fragments.join(',')}${suffixFor(truncated)}`;
  if (encoder.encode(body).byteLength > MAX_LINKS_RESPONSE_BYTES) {
    return jsonBody(200, `${prefix}${suffixFor(true)}`);
  }
  return jsonBody(200, body);
}

function parseLinksResult(result: unknown):
  | {
      readonly links: readonly unknown[];
      readonly truncated: boolean;
    }
  | undefined {
  if (Array.isArray(result)) return { links: result, truncated: false };
  if (!isRecord(result) || !Array.isArray(result.links)) return undefined;
  const links: readonly unknown[] = result.links;
  return { links, truncated: result.truncated === true };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function limitOutlineEntries(entries: readonly unknown[], maxBytes: number): OutlineLimit {
  const result: unknown[] = [];
  let bytes = 2;
  let truncated = false;
  for (const item of entries) {
    if (!isRecord(item)) {
      truncated = true;
      continue;
    }
    const childrenValue = item.children;
    const children = Array.isArray(childrenValue) ? childrenValue : [];
    const comma = result.length > 0 ? 1 : 0;
    const shell = { ...item, children: [] as readonly unknown[] };
    const shellBytes = encoder.encode(JSON.stringify(shell)).byteLength;
    const childBudget = maxBytes - (bytes + comma + shellBytes - 2);
    if (childBudget < 2) {
      truncated = true;
      break;
    }
    const limitedChildren = limitOutlineEntries(children, childBudget);
    const candidate = { ...item, children: limitedChildren.entries };
    const entryBytes = encoder.encode(JSON.stringify(candidate)).byteLength;
    if (bytes + comma + entryBytes > maxBytes) {
      truncated = true;
      break;
    }
    result.push(candidate);
    bytes += comma + entryBytes;
    if (limitedChildren.truncated) {
      truncated = true;
      break;
    }
  }
  return { entries: result, truncated };
}

function limitedOutlineResponse(outline: readonly unknown[]): Response {
  const full = JSON.stringify({ outline, truncated: false });
  if (encoder.encode(full).byteLength <= MAX_OUTLINE_RESPONSE_BYTES) {
    return jsonBody(200, full);
  }
  const limited = limitOutlineEntries(outline, MAX_OUTLINE_RESPONSE_BYTES - 64);
  const body = JSON.stringify({ outline: limited.entries, truncated: true });
  if (encoder.encode(body).byteLength > MAX_OUTLINE_RESPONSE_BYTES) {
    return jsonBody(200, JSON.stringify({ outline: [], truncated: true }));
  }
  return jsonBody(200, body);
}

const handle: FeatureRouteHandler = async (context: FeatureRouteContext) => {
  const { request, url, documentId, document, engine } = context;
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (
    segments.length < 4 ||
    segments[0] !== 'api' ||
    segments[1] !== 'documents' ||
    segments[2] !== documentId
  ) {
    return undefined;
  }
  const resource = segments[3];
  if (resource !== 'links' && resource !== 'outline') return undefined;
  if (request.method.toUpperCase() !== 'GET') {
    return json(405, { error: 'Método no permitido' });
  }
  if (resource === 'outline') {
    if (segments.length !== 4) return undefined;
    try {
      const result = await engine.call(documentId, 'outline', undefined, request.signal);
      if (!Array.isArray(result)) return json(500, { error: 'Respuesta de índice no válida' });
      const outline: readonly unknown[] = result;
      return limitedOutlineResponse(outline);
    } catch (error) {
      if (error instanceof PageError) return json(422, { error: error.message });
      if (error instanceof EngineBusyError) return json(503, { error: error.message });
      if (error instanceof EngineTimeoutError) return json(504, { error: error.message });
      if (error instanceof DocumentClosedError) return json(410, { error: error.message });
      if (error instanceof Error && error.name === 'AbortError') {
        return json(408, { error: 'Petición cancelada' });
      }
      throw error;
    }
  }
  if (segments.length !== 5) return undefined;
  const pageText = segments[4] ?? '';
  if (!/^\d+$/.test(pageText)) return json(404, { error: 'Página no encontrada' });
  const pageIndex = Number(pageText);
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex >= document.pageCount) {
    return json(404, { error: 'Página no encontrada' });
  }
  try {
    const result = await engine.call(documentId, 'links', { page: pageIndex }, request.signal);
    const parsed = parseLinksResult(result);
    if (parsed === undefined) return json(500, { error: 'Respuesta de enlaces no válida' });
    return limitedLinksResponse(pageIndex, parsed.links, parsed.truncated);
  } catch (error) {
    if (error instanceof PageError) return json(422, { error: error.message });
    if (error instanceof EngineBusyError) return json(503, { error: error.message });
    if (error instanceof EngineTimeoutError) return json(504, { error: error.message });
    if (error instanceof DocumentClosedError) return json(410, { error: error.message });
    if (error instanceof Error && error.name === 'AbortError') {
      return json(408, { error: 'Petición cancelada' });
    }
    throw error;
  }
};

export default handle;
