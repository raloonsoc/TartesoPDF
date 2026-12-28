import { PageError } from '../../src/render/open-document.ts';
import { DocumentClosedError, EngineBusyError, EngineTimeoutError } from '../engine-pool.ts';
import type { FeatureRouteContext, FeatureRouteHandler } from '../server.ts';
import { isWorkerTextChunk, MAX_TEXT_CHUNK_BYTES, MAX_TEXT_GLYPHS } from '../worker-protocol.ts';

const encoder = new TextEncoder();

function json(status: number, value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function parseCursor(value: string | null): number | undefined {
  if (value === null) return 0;
  if (!/^\d+$/.test(value)) return undefined;
  const cursor = Number(value);
  if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > MAX_TEXT_GLYPHS) return undefined;
  return cursor;
}

const handle: FeatureRouteHandler = async (context: FeatureRouteContext) => {
  const { request, url, documentId, document, engine } = context;
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (segments.length !== 5 || segments[3] !== 'text' || segments[2] !== documentId) {
    return undefined;
  }
  if (request.method.toUpperCase() !== 'GET') {
    return json(405, { error: 'Método no permitido' });
  }
  const pageText = segments[4] ?? '';
  if (!/^\d+$/.test(pageText)) return json(404, { error: 'Página no encontrada' });
  const pageIndex = Number(pageText);
  if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex >= document.pageCount) {
    return json(404, { error: 'Página no encontrada' });
  }
  const cursor = parseCursor(url.searchParams.get('cursor'));
  if (cursor === undefined) return json(400, { error: 'Cursor de texto no válido' });
  try {
    const result = await engine.call(
      documentId,
      'text',
      { page: pageIndex, cursor },
      request.signal,
    );
    if (
      !isWorkerTextChunk(result) ||
      encoder.encode(result.body).byteLength > MAX_TEXT_CHUNK_BYTES
    ) {
      return json(500, { error: 'Respuesta de texto no válida' });
    }
    return new Response(result.body, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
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
