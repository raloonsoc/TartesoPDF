import { describe, expect, jest, test } from 'bun:test';
import { type DocumentSummary, type RenderedPage, ViewerApiError } from '../viewer/client/api.ts';
import { DocumentSession, type SessionApi } from '../viewer/client/document-session.ts';
import type { OpenableFile } from '../viewer/client/document-open.ts';
import { bindSessionLifecycle } from '../viewer/client/session-lifecycle.ts';

const SUMMARY: DocumentSummary = {
  id: 'documento',
  name: 'prueba.pdf',
  pageCount: 2,
  size: 4,
};

function source(): OpenableFile {
  return {
    name: 'prueba.pdf',
    size: 4,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
  };
}

function page(): RenderedPage {
  return {
    page: 0,
    side: 64,
    width: 2,
    height: 2,
    widthPoints: 200,
    heightPoints: 300,
    geometry: {
      cropBox: { left: 0, bottom: 0, right: 200, top: 300 },
      rotation: 0,
      userUnit: 1,
    },
    pixels: new Uint8ClampedArray(16),
    renderMs: 1,
    partial: false,
    problemCount: 0,
  };
}

function notFound(): ViewerApiError {
  return new ViewerApiError('Documento no encontrado', 404);
}

type LifecycleEventTarget = {
  addEventListener(type: string, listener: () => void): void;
  dispatch(type: string): void;
};

function lifecycleTarget(): LifecycleEventTarget & { visibilityState: string } {
  const listeners = new Map<string, (() => void)[]>();
  return {
    visibilityState: 'visible',
    addEventListener(type, listener) {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    dispatch(type) {
      for (const listener of listeners.get(type) ?? []) listener();
    },
  };
}

function withLifecycleGlobals(
  run: (
    fakeDocument: LifecycleEventTarget & { visibilityState: string },
    fakeWindow: LifecycleEventTarget,
  ) => Promise<void>,
): Promise<void> {
  const fakeDocument = lifecycleTarget();
  const fakeWindow = lifecycleTarget();
  const hadDocument = Reflect.has(globalThis, 'document');
  const hadWindow = Reflect.has(globalThis, 'window');
  const previousDocument = Reflect.get(globalThis, 'document');
  const previousWindow = Reflect.get(globalThis, 'window');
  Reflect.set(globalThis, 'document', fakeDocument);
  Reflect.set(globalThis, 'window', fakeWindow);
  return run(fakeDocument, fakeWindow).finally(() => {
    if (hadDocument) Reflect.set(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (hadWindow) Reflect.set(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  });
}

describe('sesión del documento en el cliente', () => {
  test('ocultar la pestaña abierta mantiene la renovación y al volver recupera', async () => {
    jest.useFakeTimers();
    try {
      await withLifecycleGlobals(async (fakeDocument) => {
        let reads = 0;
        const api: SessionApi = {
          request: async () => new Response(null, { status: 200 }),
          renderPage: async () => page(),
          readDocument: async () => {
            reads += 1;
            return SUMMARY;
          },
          recoverDocument: async () => SUMMARY,
          deleteDocument: async () => undefined,
        };
        const session = new DocumentSession(api, { renewIntervalMs: 10 });
        bindSessionLifecycle(session);
        session.setDocument(SUMMARY, source());
        fakeDocument.visibilityState = 'hidden';
        fakeDocument.dispatch('visibilitychange');
        jest.advanceTimersByTime(10);
        await Promise.resolve();
        expect(reads).toBe(1);
        jest.advanceTimersByTime(10);
        await Promise.resolve();
        expect(reads).toBeGreaterThanOrEqual(2);
        const beforeReturn = reads;
        fakeDocument.visibilityState = 'visible';
        fakeDocument.dispatch('visibilitychange');
        await Promise.resolve();
        expect(reads).toBeGreaterThan(beforeReturn);
        session.clearDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test('ocultar tras pagehide no reanuda la sesión pausada y al volver sí lo hace', async () => {
    jest.useFakeTimers();
    try {
      await withLifecycleGlobals(async (fakeDocument, fakeWindow) => {
        let reads = 0;
        const api: SessionApi = {
          request: async () => new Response(null, { status: 200 }),
          renderPage: async () => page(),
          readDocument: async () => {
            reads += 1;
            return SUMMARY;
          },
          recoverDocument: async () => SUMMARY,
          deleteDocument: async () => undefined,
        };
        const session = new DocumentSession(api, { renewIntervalMs: 10 });
        bindSessionLifecycle(session);
        session.setDocument(SUMMARY, source());
        fakeWindow.dispatch('pagehide');
        jest.advanceTimersByTime(100);
        await Promise.resolve();
        expect(reads).toBe(0);
        fakeDocument.visibilityState = 'hidden';
        fakeDocument.dispatch('visibilitychange');
        jest.advanceTimersByTime(100);
        await Promise.resolve();
        expect(reads).toBe(0);
        fakeDocument.visibilityState = 'visible';
        fakeDocument.dispatch('visibilitychange');
        await Promise.resolve();
        expect(reads).toBeGreaterThanOrEqual(1);
        session.clearDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });
  test('comparte una única recuperación ante 404 concurrentes de varias rutas', async () => {
    let recovered = false;
    let recoverCalls = 0;
    let requestCalls = 0;
    let renderCalls = 0;
    let releaseRecovery: (() => void) | undefined;
    let recoveryStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      recoveryStarted = resolve;
    });
    const api: SessionApi = {
      request: async () => {
        requestCalls += 1;
        if (!recovered) {
          return new Response(JSON.stringify({ error: 'no' }), { status: 404 });
        }
        return new Response(JSON.stringify({ page: 0, glyphs: [] }), { status: 200 });
      },
      renderPage: async () => {
        renderCalls += 1;
        if (!recovered) throw notFound();
        return page();
      },
      readDocument: async () => {
        if (!recovered) throw notFound();
        return SUMMARY;
      },
      recoverDocument: async (id, _bytes, name) => {
        recoverCalls += 1;
        expect(id).toBe('documento');
        expect(name).toBe('prueba.pdf');
        recoveryStarted?.();
        await new Promise<void>((resolve) => {
          releaseRecovery = resolve;
        });
        recovered = true;
        return SUMMARY;
      },
      deleteDocument: async () => undefined,
    };
    const session = new DocumentSession(api, { renewIntervalMs: 0 });
    session.setDocument(SUMMARY, source());
    const textRequest = session.request('/api/documents/documento/text/0');
    const linksRequest = session.request('/api/documents/documento/links/0');
    const renderRequest = session.renderPage(0, 64);
    await started;
    expect(recoverCalls).toBe(1);
    releaseRecovery?.();
    const [textResponse, linksResponse, rendered] = await Promise.all([
      textRequest,
      linksRequest,
      renderRequest,
    ]);
    expect(textResponse.status).toBe(200);
    expect(linksResponse.status).toBe(200);
    expect(rendered.width).toBe(2);
    expect(recoverCalls).toBe(1);
    expect(requestCalls).toBe(4);
    expect(renderCalls).toBe(2);
    session.clearDocument();
  });

  test('renueva la sesión mientras siga abierta y para al cerrarla', async () => {
    jest.useFakeTimers();
    try {
      let reads = 0;
      const api: SessionApi = {
        request: async () => new Response(null, { status: 200 }),
        renderPage: async () => page(),
        readDocument: async () => {
          reads += 1;
          return SUMMARY;
        },
        recoverDocument: async () => SUMMARY,
        deleteDocument: async () => undefined,
      };
      const session = new DocumentSession(api, { renewIntervalMs: 10 });
      session.setDocument(SUMMARY, source());
      jest.advanceTimersByTime(10);
      await Promise.resolve();
      jest.advanceTimersByTime(10);
      await Promise.resolve();
      expect(reads).toBeGreaterThanOrEqual(2);
      session.clearDocument();
      const afterClose = reads;
      jest.advanceTimersByTime(100);
      await Promise.resolve();
      expect(reads).toBe(afterClose);
    } finally {
      jest.useRealTimers();
    }
  });

  test('reintenta tras tres fallos transitorios y un enfriamiento acotado', async () => {
    let now = 1_000;
    let recoverCalls = 0;
    let succeed = false;
    const api: SessionApi = {
      request: async () => new Response(null, { status: 404 }),
      renderPage: async () => {
        throw notFound();
      },
      readDocument: async () => {
        throw notFound();
      },
      recoverDocument: async () => {
        recoverCalls += 1;
        if (!succeed) throw new Error('fallo transitorio');
        return SUMMARY;
      },
      deleteDocument: async () => undefined,
    };
    const session = new DocumentSession(api, {
      renewIntervalMs: 0,
      recoveryCooldownMs: 500,
      now: () => now,
    });
    session.setDocument(SUMMARY, source());
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const response = await session.request('/api/documents/documento/text/0');
      expect(response.status).toBe(404);
    }
    expect(recoverCalls).toBe(3);
    succeed = true;
    const blocked = await session.request('/api/documents/documento/text/0');
    expect(blocked.status).toBe(404);
    expect(recoverCalls).toBe(3);
    now += 500;
    await session.request('/api/documents/documento/text/0');
    expect(recoverCalls).toBe(4);
    session.clearDocument();
  });

  test('reanudar invalida un latido colgado y arranca otro', async () => {
    let reads = 0;
    const resolvers: (() => void)[] = [];
    const api: SessionApi = {
      request: async () => new Response(null, { status: 200 }),
      renderPage: async () => page(),
      readDocument: () => {
        reads += 1;
        return new Promise<DocumentSummary>((resolve) => {
          resolvers.push(() => resolve(SUMMARY));
        });
      },
      recoverDocument: async () => SUMMARY,
      deleteDocument: async () => undefined,
    };
    const session = new DocumentSession(api, { renewIntervalMs: 0 });
    session.setDocument(SUMMARY, source());
    session.resume();
    expect(reads).toBe(1);
    session.resume();
    expect(reads).toBe(2);
    resolvers[1]?.();
    await Promise.resolve();
    await Promise.resolve();
    session.clearDocument();
  });

  test('borra la sesión fantasma si se sustituye durante el POST de recuperación', async () => {
    let recoveryStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      recoveryStarted = resolve;
    });
    const deleted: string[] = [];
    const api: SessionApi = {
      request: async () => new Response(null, { status: 404 }),
      renderPage: async () => {
        throw notFound();
      },
      readDocument: async () => {
        throw notFound();
      },
      recoverDocument: async (_id, _bytes, _name, signal) =>
        new Promise<DocumentSummary>((_resolve, reject) => {
          recoveryStarted?.();
          signal?.addEventListener('abort', () => {
            const error = new Error('cancelada');
            error.name = 'AbortError';
            reject(error);
          });
        }),
      deleteDocument: async (id) => {
        deleted.push(id);
      },
    };
    const session = new DocumentSession(api, { renewIntervalMs: 0 });
    session.setDocument(SUMMARY, source());
    const pending = session.request('/api/documents/documento/text/0');
    await started;
    session.setDocument({ ...SUMMARY, id: 'nuevo', name: 'nuevo.pdf' }, source());
    const response = await pending;
    expect(response.status).toBe(404);
    expect(deleted).toEqual(['documento']);
    expect(session.current?.id).toBe('nuevo');
    session.clearDocument();
  });

  test('no reenvía el documento ante 404 de página o ruta si el documento existe', async () => {
    let recoverCalls = 0;
    let readCalls = 0;
    const api: SessionApi = {
      request: async (path) => {
        if (path.includes('/text/9')) {
          return new Response(JSON.stringify({ error: 'Página no encontrada' }), { status: 404 });
        }
        return new Response(null, { status: 200 });
      },
      renderPage: async () => {
        throw notFound();
      },
      readDocument: async () => {
        readCalls += 1;
        return SUMMARY;
      },
      recoverDocument: async () => {
        recoverCalls += 1;
        return SUMMARY;
      },
      deleteDocument: async () => undefined,
    };
    const session = new DocumentSession(api, { renewIntervalMs: 0 });
    session.setDocument(SUMMARY, source());
    const response = await session.request('/api/documents/documento/text/9');
    expect(response.status).toBe(404);
    await expect(session.renderPage(5, 64)).rejects.toMatchObject({ status: 404 });
    expect(recoverCalls).toBe(0);
    expect(readCalls).toBe(2);
    session.clearDocument();
  });

  test('no reabre un documento sustituido mientras se recuperaba', async () => {
    let releaseRead: (() => void) | undefined;
    let readStarted: (() => void) | undefined;
    const reading = new Promise<void>((resolve) => {
      readStarted = resolve;
    });
    let recoverCalls = 0;
    let deletes = 0;
    const api: SessionApi = {
      request: async () => new Response(null, { status: 404 }),
      renderPage: async () => {
        throw notFound();
      },
      readDocument: async () => {
        throw notFound();
      },
      recoverDocument: async () => {
        recoverCalls += 1;
        return SUMMARY;
      },
      deleteDocument: async () => {
        deletes += 1;
      },
    };
    const delayedSource: OpenableFile = {
      name: 'prueba.pdf',
      size: 4,
      arrayBuffer: () => {
        readStarted?.();
        return new Promise<ArrayBuffer>((resolve) => {
          releaseRead = () => resolve(new ArrayBuffer(4));
        });
      },
    };
    const session = new DocumentSession(api, { renewIntervalMs: 0 });
    session.setDocument(SUMMARY, delayedSource);
    const pending = session.request('/api/documents/documento/text/0');
    await reading;
    session.setDocument({ ...SUMMARY, id: 'nuevo', name: 'nuevo.pdf' }, source());
    releaseRead?.();
    const response = await pending;
    expect(response.status).toBe(404);
    expect(recoverCalls).toBe(0);
    expect(deletes).toBe(0);
    session.clearDocument();
  });
});
