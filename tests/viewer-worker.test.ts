import { describe, expect, test } from 'bun:test';
import { DocumentClosedError, EnginePool } from '../viewer/engine-pool.ts';
import {
  OPEN_TIME_LIMIT_MS,
  PAGE_TIME_LIMIT_MS,
  QUEUE_TIME_LIMIT_MS,
  serverIdleTimeoutSeconds,
} from '../viewer/limits.ts';
import { createViewerServer } from '../viewer/server.ts';
import { buildSlowAndFastPdf } from './viewer-fixtures.ts';

function headers(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return { 'X-Tarteso-Token': token, ...extra };
}

async function openSlowDocument(
  server: Awaited<ReturnType<typeof createViewerServer>>,
  pdf: Uint8Array,
): Promise<string> {
  const response = await fetch(`${server.origin}/api/documents`, {
    method: 'POST',
    headers: headers(server.token, {
      Origin: server.origin,
      'Content-Type': 'application/pdf',
    }),
    body: pdf,
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { id: string };
  return body.id;
}

function delayedProbeWorker(): Worker {
  return new Worker(new URL('./delayed-probe-worker.ts', import.meta.url).href);
}

describe('trabajadores del motor del visor', () => {
  test('el margen de inactividad HTTP cubre cola, apertura, página y gracia', () => {
    expect(
      serverIdleTimeoutSeconds(QUEUE_TIME_LIMIT_MS, OPEN_TIME_LIMIT_MS, PAGE_TIME_LIMIT_MS),
    ).toBe(47);
    expect(serverIdleTimeoutSeconds(0, 0, 0)).toBe(15);
  });

  test('incluye la apertura en el plazo si el trabajo abre el documento en otro trabajador', async () => {
    const pool = new EnginePool({
      workerCount: 2,
      maxQueuePerWorker: 4,
      createWorker: delayedProbeWorker,
    });
    try {
      const limits = { maxOpenMilliseconds: 500, pageMilliseconds: 500 };
      await pool.openDocument('doc', new Uint8Array(0), limits);
      const occupying = pool.call('doc', 'probe', { delayMs: 2000 });
      const crossSlot = pool.call('doc', 'probe', { delayMs: 2750 });
      const results = await Promise.allSettled([occupying, crossSlot]);
      expect(results[0]?.status).toBe('fulfilled');
      expect(results[1]?.status).toBe('fulfilled');
    } finally {
      pool.stop();
    }
  }, 15_000);

  test('abortar un trabajo activo conserva el temporizador y sustituye al trabajador', async () => {
    const pool = new EnginePool({
      workerCount: 1,
      maxQueuePerWorker: 4,
      responseTimeoutMs: 1000,
      createWorker: delayedProbeWorker,
    });
    try {
      await pool.openDocument('doc', new Uint8Array(0), {
        maxOpenMilliseconds: 5000,
        pageMilliseconds: 5000,
      });
      const debug = pool as unknown as { slots: { worker: Worker }[] };
      const before = debug.slots[0]?.worker;
      if (before === undefined) throw new Error('Falta el trabajador');
      const controller = new AbortController();
      const hanging = pool.call('doc', 'probe', { delayMs: 5000 }, controller.signal);
      controller.abort();
      await expect(hanging).rejects.toMatchObject({ name: 'AbortError' });
      await Bun.sleep(1200);
      expect(debug.slots[0]?.worker).not.toBe(before);
      const fast = await pool.call('doc', 'probe', { delayMs: 0 });
      expect(fast).toEqual({ delayMs: 0 });
    } finally {
      pool.stop();
    }
  }, 15_000);

  test('rechaza el dibujo en curso al cerrar y permite reabrir sin contaminar', async () => {
    const pool = new EnginePool({
      workerCount: 1,
      maxQueuePerWorker: 4,
      createWorker: delayedProbeWorker,
    });
    try {
      const bytes = new Uint8Array(4);
      const limits = { maxOpenMilliseconds: 5000, pageMilliseconds: 5000 };
      await pool.openDocument('doc', bytes, limits);
      const running = pool.renderPage('doc', 0, 32);
      const queued = pool.renderPage('doc', 0, 32);
      const settled = Promise.allSettled([running, queued]);
      pool.closeDocument('doc');
      const results = await Promise.race([settled, Bun.sleep(1000).then(() => 'timeout' as const)]);
      expect(results).not.toBe('timeout');
      if (results === 'timeout') return;
      for (const result of results) {
        expect(result.status).toBe('rejected');
        if (result.status === 'rejected') {
          expect(result.reason).toBeInstanceOf(DocumentClosedError);
        }
      }
      expect(await pool.openDocument('doc', bytes, limits)).toBe(1);
      const rendered = await pool.renderPage('doc', 0, 32);
      expect(rendered.width).toBe(1);
      expect(rendered.height).toBe(1);
    } finally {
      pool.stop();
    }
  }, 10_000);

  test('registra el documento antes de resolver la apertura y pasa el cupo de hilos', async () => {
    const pool = new EnginePool({ workerCount: 1, maxWorkersPerWorker: 3 });
    try {
      const pdf = buildSlowAndFastPdf();
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const debug = pool as unknown as {
        slots: { docs: Set<string> }[];
        documents: Map<string, { limits: { maxWorkers?: number } }>;
      };
      expect(debug.slots[0]?.docs.has('doc')).toBe(true);
      expect(debug.documents.get('doc')?.limits.maxWorkers).toBe(3);
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('rechaza la cola si el trabajador termina inesperadamente y se recupera', async () => {
    const pool = new EnginePool({ workerCount: 1, maxQueuePerWorker: 4 });
    try {
      const pdf = buildSlowAndFastPdf(50_000);
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const running = pool.renderPage('doc', 0, 1600);
      const queued = pool.renderPage('doc', 1, 100);
      const settled = Promise.allSettled([running, queued]);
      const debug = pool as unknown as { slots: { worker: Worker }[] };
      await debug.slots[0]?.worker.terminate();
      const results = await Promise.race([settled, Bun.sleep(3000).then(() => 'timeout' as const)]);
      expect(results).not.toBe('timeout');
      if (results === 'timeout') return;
      expect(results[0]?.status).toBe('rejected');
      expect(results[1]?.status).toBe('rejected');
      const rendered = await pool.renderPage('doc', 1, 100);
      expect(rendered.width).toBe(67);
      expect(rendered.height).toBe(100);
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('rechaza y sustituye el trabajador si responde algo inválido', async () => {
    const pool = new EnginePool({ workerCount: 1, maxQueuePerWorker: 4 });
    try {
      const pdf = buildSlowAndFastPdf();
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const running = pool.renderPage('doc', 0, 1200);
      const settled = running.then(
        () => 'resolved' as const,
        (error: unknown) => error,
      );
      const debug = pool as unknown as { slots: { worker: Worker }[] };
      const worker = debug.slots[0]?.worker;
      if (worker === undefined) throw new Error('Falta el trabajador');
      const event = { data: { invalid: true } } as unknown as Parameters<
        NonNullable<typeof worker.onmessage>
      >[0];
      worker.onmessage?.(event);
      const result = await Promise.race([settled, Bun.sleep(2000).then(() => 'timeout' as const)]);
      expect(result).not.toBe('timeout');
      expect(result).toBeInstanceOf(Error);
      const rendered = await pool.renderPage('doc', 1, 100);
      expect(rendered.width).toBe(67);
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('limita la espera en cola de un trabajo', async () => {
    const pool = new EnginePool({
      workerCount: 1,
      maxQueuePerWorker: 4,
      queueTimeLimitMs: 20,
      responseTimeoutMs: 10_000,
    });
    try {
      const pdf = buildSlowAndFastPdf(50_000);
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const running = pool.renderPage('doc', 0, 1600);
      const queued = pool.renderPage('doc', 1, 100);
      const result = await Promise.race([
        queued.then(
          () => undefined,
          (error: unknown) => error,
        ),
        Bun.sleep(1000).then(() => 'timeout' as const),
      ]);
      expect(result).not.toBe('timeout');
      expect(result).toBeInstanceOf(Error);
      if (result instanceof Error) expect(result.name).toBe('EngineTimeoutError');
      await running;
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('atiende una petición mientras otro trabajador dibuja una página pesada', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const id = await openSlowDocument(server, buildSlowAndFastPdf(200_000));
      let heavyFinished = false;
      const heavyPromise = fetch(`${server.origin}/api/documents/${id}/pages/0?side=1600`, {
        headers: headers(server.token),
      }).then(async (response) => {
        await response.arrayBuffer();
        heavyFinished = true;
        return response;
      });
      await Bun.sleep(30);
      const started = performance.now();
      const metadata = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: headers(server.token),
      });
      const metadataMs = performance.now() - started;
      expect(metadata.status).toBe(200);
      const pageStarted = performance.now();
      const simple = await fetch(`${server.origin}/api/documents/${id}/pages/1?side=100`, {
        headers: headers(server.token),
      });
      const simpleMs = performance.now() - pageStarted;
      expect(simple.status).toBe(200);
      expect((await simple.arrayBuffer()).byteLength).toBe(67 * 100 * 4);
      expect(metadataMs).toBeLessThan(200);
      expect(simpleMs).toBeLessThan(400);
      expect(heavyFinished).toBe(false);
      const heavy = await heavyPromise;
      expect(heavy.status).toBe(200);
    } finally {
      server.stop();
    }
  }, 20_000);

  test('rechaza una petición no clonable y sigue usando el trabajador', async () => {
    const pool = new EnginePool({ workerCount: 1, maxQueuePerWorker: 4 });
    try {
      const pdf = buildSlowAndFastPdf();
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const failed = await Promise.race([
        pool.call('doc', 'render', { page: 1, side: 100, bad: () => undefined }).then(
          () => undefined,
          (error) => error,
        ),
        Bun.sleep(1000).then(() => 'timeout' as const),
      ]);
      expect(failed).not.toBe('timeout');
      expect(failed).toBeInstanceOf(Error);
      const rendered = await Promise.race([
        pool.renderPage('doc', 1, 100),
        Bun.sleep(2000).then(() => undefined),
      ]);
      expect(rendered?.width).toBe(67);
      expect(rendered?.height).toBe(100);
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('sustituye un trabajador caído y vuelve a abrir el documento', async () => {
    const pool = new EnginePool({ workerCount: 1, maxQueuePerWorker: 4 });
    try {
      const pdf = buildSlowAndFastPdf();
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const running = pool.renderPage('doc', 0, 1600);
      const queued = pool.renderPage('doc', 1, 100);
      const settled = Promise.allSettled([running, queued]);
      const debug = pool as unknown as {
        slots: {
          worker: { onerror: ((event: { message: string }) => void) | null };
        }[];
      };
      debug.slots[0]?.worker.onerror?.({ message: 'fallo simulado' });
      const results = await settled;
      expect(results[0]?.status).toBe('rejected');
      expect(results[1]?.status).toBe('rejected');
      if (results[0]?.status === 'rejected') {
        expect(String(results[0].reason)).toContain('fallo simulado');
      }
      const rendered = await pool.renderPage('doc', 1, 100);
      expect(rendered.width).toBe(67);
      expect(rendered.height).toBe(100);
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('no resucita el documento en el trabajador si se cierra durante el dibujo', async () => {
    const pool = new EnginePool({ workerCount: 1, maxQueuePerWorker: 4 });
    try {
      const pdf = buildSlowAndFastPdf();
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      await pool.openDocument('doc', bytes, limits);
      const rendering = pool.renderPage('doc', 0, 1200).then(
        () => 'resolved' as const,
        () => 'rejected' as const,
      );
      pool.closeDocument('doc');
      await rendering;
      const debug = pool as unknown as { slots: { docs: Set<string> }[] };
      expect(debug.slots[0]?.docs.has('doc')).toBe(false);
      await pool.openDocument('doc', bytes, limits);
      const rendered = await pool.renderPage('doc', 1, 100);
      expect(rendered.width).toBe(67);
    } finally {
      pool.stop();
    }
  }, 20_000);

  test('descarta una petición en cola que se cancela antes de empezar', async () => {
    const pool = new EnginePool({ workerCount: 1, maxQueuePerWorker: 4 });
    try {
      const pdf = buildSlowAndFastPdf();
      const bytes = new Uint8Array(pdf.byteLength);
      bytes.set(pdf);
      const limits = { maxOpenMilliseconds: 10_000, pageMilliseconds: 15_000 };
      const pageCount = await pool.openDocument('doc', bytes, limits);
      expect(pageCount).toBe(2);
      const heavy = pool.renderPage('doc', 0, 1200);
      const controller = new AbortController();
      const queued = pool.renderPage('doc', 1, 100, controller.signal);
      controller.abort();
      await expect(queued).rejects.toMatchObject({ name: 'AbortError' });
      const first = await heavy;
      expect(first.width).toBeGreaterThan(100);
      const second = await pool.renderPage('doc', 1, 100);
      expect(second.width).toBe(67);
      expect(second.height).toBe(100);
    } finally {
      pool.stop();
    }
  }, 20_000);
});
