import { randomBytes } from 'node:crypto';
import { DocumentError, PageError } from '../src/render/open-document.ts';
import {
  DocumentQuotaError,
  DocumentStore,
  type StoredViewerDocument,
  type UploadReservation,
} from './document-store.ts';
import {
  DocumentClosedError,
  EngineBusyError,
  EnginePool,
  EngineTimeoutError,
} from './engine-pool.ts';
import { dispatchFeature, loadFeatureHandlers, ViewerServerError } from './feature-routes.ts';
import {
  contentTypeAllowed,
  documentName,
  finalize,
  json,
  parsePageIndex,
  parseSide,
  readLimitedBody,
  text,
  tokenMatches,
  withHeaders,
} from './http.ts';
import {
  DEFAULT_RENDER_SIDE,
  DOCUMENT_ID_BYTES,
  MAX_DOCUMENTS,
  MAX_RENDER_SIDE,
  MAX_TOTAL_DOCUMENT_BYTES,
  MAX_UPLOAD_BYTES,
  MAX_VIEWER_PAGES,
  MIN_RENDER_SIDE,
  OPEN_TIME_LIMIT_MS,
  PAGE_TIME_LIMIT_MS,
  QUEUE_TIME_LIMIT_MS,
  serverIdleTimeoutSeconds,
  TOKEN_BYTES,
} from './limits.ts';
import { createStaticAssets } from './static-assets.ts';

export type {
  FeatureRouteContext,
  FeatureRouteHandler,
} from './feature-routes.ts';
export { ViewerServerError } from './feature-routes.ts';

export type ViewerServerOptions = {
  readonly token?: string;
  readonly port?: number;
  readonly maxUploadBytes?: number;
  readonly maxTotalBytes?: number;
  readonly maxDocuments?: number;
  readonly maxPages?: number;
  readonly minRenderSide?: number;
  readonly maxRenderSide?: number;
  readonly openTimeLimitMs?: number;
  readonly pageTimeLimitMs?: number;
  readonly queueTimeLimitMs?: number;
  readonly maxWorkersPerWorker?: number;
  readonly createWorker?: () => Worker;
};

export type ViewerServer = {
  readonly origin: string;
  readonly url: string;
  readonly token: string;
  stop(): void;
};

type RouteSettings = {
  readonly token: string;
  readonly maxUploadBytes: number;
  readonly maxTotalBytes: number;
  readonly maxDocuments: number;
  readonly maxPages: number;
  readonly minRenderSide: number;
  readonly maxRenderSide: number;
  readonly openTimeLimitMs: number;
  readonly pageTimeLimitMs: number;
  readonly queueTimeLimitMs: number;
};

export async function createViewerServer(options: ViewerServerOptions = {}): Promise<ViewerServer> {
  const settings: RouteSettings = {
    token: options.token ?? randomBytes(TOKEN_BYTES).toString('base64url'),
    maxUploadBytes: options.maxUploadBytes ?? MAX_UPLOAD_BYTES,
    maxTotalBytes: options.maxTotalBytes ?? MAX_TOTAL_DOCUMENT_BYTES,
    maxDocuments: options.maxDocuments ?? MAX_DOCUMENTS,
    maxPages: options.maxPages ?? MAX_VIEWER_PAGES,
    minRenderSide: options.minRenderSide ?? MIN_RENDER_SIDE,
    maxRenderSide: options.maxRenderSide ?? MAX_RENDER_SIDE,
    openTimeLimitMs: options.openTimeLimitMs ?? OPEN_TIME_LIMIT_MS,
    pageTimeLimitMs: options.pageTimeLimitMs ?? PAGE_TIME_LIMIT_MS,
    queueTimeLimitMs: options.queueTimeLimitMs ?? QUEUE_TIME_LIMIT_MS,
  };
  if (settings.token.length === 0) throw new ViewerServerError('El token no puede estar vacío');
  if (settings.maxRenderSide < settings.minRenderSide) {
    throw new ViewerServerError('El lateral máximo no puede ser menor que el mínimo');
  }
  const staticAssets = createStaticAssets();
  const featureHandlers = await loadFeatureHandlers();
  const documents = new DocumentStore(settings.maxDocuments, settings.maxTotalBytes);
  const engine = new EnginePool({
    queueTimeLimitMs: settings.queueTimeLimitMs,
    ...(options.maxWorkersPerWorker !== undefined
      ? { maxWorkersPerWorker: options.maxWorkersPerWorker }
      : {}),
    ...(options.createWorker !== undefined ? { createWorker: options.createWorker } : {}),
  });
  const idleTimeoutSeconds = serverIdleTimeoutSeconds(
    settings.queueTimeLimitMs,
    settings.openTimeLimitMs,
    settings.pageTimeLimitMs,
  );
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: options.port ?? 0,
    idleTimeout: idleTimeoutSeconds,
    async fetch(request) {
      try {
        const response = await route(request);
        const isApi = new URL(request.url).pathname.startsWith('/api/');
        return finalize(response, isApi);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'error desconocido';
        process.stderr.write(`visor: ${message}\n`);
        return json(500, { error: 'Error interno del visor' });
      }
    },
  });

  function originOf(): string {
    return `http://127.0.0.1:${server.port}`;
  }

  function authorizedApi(request: Request): Response | undefined {
    const method = request.method.toUpperCase();
    if (method === 'OPTIONS') return text(403, 'Origen no permitido');
    const origin = request.headers.get('origin');
    const expectedOrigin = originOf();
    if (origin !== null && origin !== expectedOrigin) {
      return json(403, { error: 'Origen no permitido' });
    }
    if ((method === 'POST' || method === 'DELETE') && origin !== expectedOrigin) {
      return json(403, { error: 'Origen no permitido' });
    }
    const site = request.headers.get('sec-fetch-site');
    if (site !== null && site !== 'same-origin' && site !== 'none') {
      return json(403, { error: 'Origen no permitido' });
    }
    if (!tokenMatches(settings.token, request.headers.get('x-tarteso-token'))) {
      return json(401, { error: 'Token inválido' });
    }
    return undefined;
  }

  async function createDocument(request: Request): Promise<Response> {
    if (!contentTypeAllowed(request)) {
      return json(415, { error: 'El contenido debe ser un PDF' });
    }
    const declaredHeader = request.headers.get('content-length');
    let declared: number | undefined;
    if (declaredHeader !== null) {
      const value = Number(declaredHeader);
      if (!Number.isSafeInteger(value) || value < 0) {
        return json(400, { error: 'Tamaño de contenido no válido' });
      }
      if (value > settings.maxUploadBytes) {
        return json(413, { error: 'El PDF supera el tamaño permitido' });
      }
      declared = value;
    }
    let reservation: UploadReservation;
    try {
      reservation = documents.reserveUpload(declared ?? settings.maxUploadBytes);
    } catch (error) {
      if (error instanceof DocumentQuotaError) return json(429, { error: error.message });
      throw error;
    }
    try {
      const read = await readLimitedBody(request, settings.maxUploadBytes);
      if (read.kind === 'too-large')
        return json(413, { error: 'El PDF supera el tamaño permitido' });
      if (read.kind === 'invalid-length') {
        return json(400, { error: 'Tamaño de contenido no válido' });
      }
      if (read.bytes.length > reservation.bytes) {
        return json(400, { error: 'Tamaño de contenido no válido' });
      }
      if (read.bytes.length === 0) return json(422, { error: 'El fichero está vacío' });
      const id = randomBytes(DOCUMENT_ID_BYTES).toString('base64url');
      const pageCount = await engine.openDocument(
        id,
        read.bytes,
        {
          maxOpenMilliseconds: settings.openTimeLimitMs,
          pageMilliseconds: settings.pageTimeLimitMs,
        },
        request.signal,
      );
      if (pageCount > settings.maxPages) {
        engine.closeDocument(id);
        return json(422, {
          error: `El documento tiene ${pageCount} páginas y el visor admite hasta ${settings.maxPages}`,
        });
      }
      const stored: StoredViewerDocument = {
        id,
        name: documentName(request),
        size: read.bytes.length,
        pageCount,
      };
      reservation.commit(stored);
      return json(200, {
        id: stored.id,
        name: stored.name,
        pageCount: stored.pageCount,
        size: stored.size,
      });
    } catch (error) {
      if (error instanceof DocumentError) return json(422, { error: error.message });
      if (error instanceof EngineBusyError) return json(503, { error: error.message });
      if (error instanceof EngineTimeoutError) return json(504, { error: error.message });
      if (error instanceof DocumentClosedError) return json(410, { error: error.message });
      if (error instanceof Error && error.name === 'AbortError') {
        return json(408, { error: 'Petición cancelada' });
      }
      throw error;
    } finally {
      reservation.release();
    }
  }

  async function renderDocumentPage(
    request: Request,
    id: string,
    stored: StoredViewerDocument,
    pageTextValue: string,
    sideValue: string | null,
  ): Promise<Response> {
    if (request.method.toUpperCase() !== 'GET') {
      return json(405, { error: 'Método no permitido' });
    }
    const pageIndex = parsePageIndex(pageTextValue, stored.pageCount);
    if (pageIndex === undefined) return json(404, { error: 'Página no encontrada' });
    const side = parseSide(
      sideValue,
      settings.minRenderSide,
      settings.maxRenderSide,
      DEFAULT_RENDER_SIDE,
    );
    if (side === undefined) return json(400, { error: 'Lateral no válido' });
    try {
      const rendered = await engine.renderPage(id, pageIndex, side, request.signal);
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'Cache-Control': 'no-store',
        'x-page-width': String(rendered.width),
        'x-page-height': String(rendered.height),
        'x-page-width-points': String(rendered.widthPoints),
        'x-page-height-points': String(rendered.heightPoints),
        'x-render-ms': rendered.renderMs.toFixed(1),
        'x-page-partial': rendered.partial ? '1' : '0',
        'x-page-problems': String(rendered.problemCount),
      };
      const pixels = new Uint8Array(
        rendered.pixels.buffer,
        rendered.pixels.byteOffset,
        rendered.pixels.byteLength,
      );
      return withHeaders(pixels, 200, headers);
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

  async function route(request: Request): Promise<Response> {
    const expectedHost = `127.0.0.1:${server.port}`;
    const host = request.headers.get('host');
    if (host === null || host.toLowerCase() !== expectedHost) {
      return text(403, 'Host no permitido');
    }
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();
    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET') return text(405, 'Método no permitido');
      const asset = staticAssets.serve(pathname);
      if (asset === undefined) return text(404, 'No encontrado');
      return asset;
    }
    const denied = authorizedApi(request);
    if (denied !== undefined) return denied;
    const segments = pathname.split('/').filter((segment) => segment.length > 0);
    if (segments[0] !== 'api' || segments[1] !== 'documents') {
      return json(404, { error: 'No encontrado' });
    }
    if (segments.length === 2) {
      if (method !== 'POST') return json(405, { error: 'Método no permitido' });
      return createDocument(request);
    }
    const id = segments[2];
    if (id === undefined) return json(404, { error: 'No encontrado' });
    const stored = documents.get(id);
    if (stored === undefined) return json(404, { error: 'Documento no encontrado' });
    if (segments.length === 3) {
      if (method === 'DELETE') {
        documents.delete(id);
        engine.closeDocument(id);
        return withHeaders(null, 204, {});
      }
      if (method !== 'GET') return json(405, { error: 'Método no permitido' });
      return json(200, {
        id: stored.id,
        name: stored.name,
        pageCount: stored.pageCount,
        size: stored.size,
      });
    }
    if (segments.length === 5 && segments[3] === 'pages') {
      return renderDocumentPage(
        request,
        id,
        stored,
        segments[4] ?? '',
        url.searchParams.get('side'),
      );
    }
    const feature: Response | undefined = await dispatchFeature({
      request,
      url,
      documentId: id,
      document: stored,
      engine,
      handlers: featureHandlers,
    });
    if (feature !== undefined) return feature;
    return json(404, { error: 'No encontrado' });
  }

  const origin = originOf();
  return {
    origin,
    url: `${origin}/#token=${settings.token}`,
    token: settings.token,
    stop() {
      engine.stop();
      server.stop(true);
    },
  };
}
