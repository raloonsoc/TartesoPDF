import { describe, expect, test } from 'bun:test';
import { request as httpRequest } from 'node:http';
import { createViewerServer, type ViewerServer } from '../viewer/server.ts';
import {
  buildGeometricPagePdf,
  buildSlowAndFastPdf,
  buildTwoPageColorsPdf,
} from './viewer-fixtures.ts';

function authHeaders(
  server: ViewerServer,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    'X-Tarteso-Token': server.token,
    Origin: server.origin,
    ...extra,
  };
}

async function openTwoPage(server: ViewerServer): Promise<string> {
  const response = await fetch(`${server.origin}/api/documents`, {
    method: 'POST',
    headers: authHeaders(server, {
      'Content-Type': 'application/pdf',
      'X-Document-Name': encodeURIComponent('prueba.pdf'),
    }),
    body: buildTwoPageColorsPdf(),
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { id: string };
  return body.id;
}

type RawResponse = {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly body: string;
};

function rawRequest(
  server: ViewerServer,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string> } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const url = new URL(server.origin);
    const request = httpRequest(
      {
        hostname: url.hostname,
        port: Number(url.port),
        path,
        method: options.method ?? 'GET',
        headers: options.headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: Object.fromEntries(
              Object.entries(response.headers).map(([key, value]) => [
                key.toLowerCase(),
                Array.isArray(value) ? value.join(', ') : (value ?? ''),
              ]),
            ),
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    request.on('error', reject);
    request.end();
  });
}

describe('servidor local del visor', () => {
  test('sirve la interfaz y la identidad sin exponer el token', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const page = await fetch(`${server.origin}/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('TartesoPDF');
      expect(html).not.toContain(server.token);
      expect(page.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect(page.headers.get('x-frame-options')).toBe('DENY');
      const css = await fetch(`${server.origin}/brand/tokens.css`);
      expect(css.status).toBe(200);
      expect(await css.text()).toContain('--bi-primary');
      const logo = await fetch(`${server.origin}/brand/favicon.svg`);
      expect(logo.status).toBe(200);
      expect(logo.headers.get('content-type')).toContain('image/svg+xml');
      const style = await fetch(`${server.origin}/style.css`);
      expect(style.status).toBe(200);
      const script = await fetch(`${server.origin}/app/main.ts`);
      expect(script.status).toBe(200);
      expect(script.headers.get('content-type')).toContain('text/javascript');
      expect(await script.text()).not.toContain('interface Viewer');
    } finally {
      server.stop();
    }
  });

  test('rechaza un Host que no es el bucle local', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const page = await rawRequest(server, '/', { headers: { Host: 'atacante.example' } });
      expect(page.status).toBe(403);
      const api = await rawRequest(server, '/api/documents', {
        method: 'POST',
        headers: {
          Host: 'atacante.example',
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
      });
      expect(api.status).toBe(403);
      expect(api.body).not.toContain('prueba');
    } finally {
      server.stop();
    }
  });

  test('exige token en la API y no lo acepta por la URL', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const missing = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: { Origin: server.origin },
      });
      expect(missing.status).toBe(401);
      const wrong = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: { 'X-Tarteso-Token': 'otro', Origin: server.origin },
      });
      expect(wrong.status).toBe(401);
      const query = await fetch(`${server.origin}/api/documents?token=${server.token}`, {
        method: 'POST',
        headers: { Origin: server.origin },
      });
      expect(query.status).toBe(401);
    } finally {
      server.stop();
    }
  });

  test('rechaza peticiones de otro origen, sin Origin y los preflight', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const crossOrigin = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: 'http://atacante.example',
          'Content-Type': 'application/pdf',
        },
        body: buildTwoPageColorsPdf(),
      });
      expect(crossOrigin.status).toBe(403);
      const withoutOrigin = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: { 'X-Tarteso-Token': server.token, 'Content-Type': 'application/pdf' },
        body: buildTwoPageColorsPdf(),
      });
      expect(withoutOrigin.status).toBe(403);
      const preflight = await fetch(`${server.origin}/api/documents`, {
        method: 'OPTIONS',
        headers: {
          Origin: server.origin,
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'x-tarteso-token',
        },
      });
      expect(preflight.status).toBe(403);
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
    } finally {
      server.stop();
    }
  });

  test('abre un PDF y dibuja una página real con render.openDocument', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const id = await openTwoPage(server);
      const listing = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(listing.status).toBe(200);
      const document = (await listing.json()) as {
        id: string;
        name: string;
        pageCount: number;
      };
      expect(document).toMatchObject({ id, name: 'prueba.pdf', pageCount: 2 });
      const page = await fetch(`${server.origin}/api/documents/${id}/pages/1?side=100`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(page.status).toBe(200);
      expect(page.headers.get('content-type')).toBe('application/octet-stream');
      expect(page.headers.get('x-page-width')).toBe('67');
      expect(page.headers.get('x-page-height')).toBe('100');
      expect(Number(page.headers.get('x-render-ms'))).toBeGreaterThanOrEqual(0);
      const pixels = new Uint8ClampedArray(await page.arrayBuffer());
      expect(pixels.length).toBe(67 * 100 * 4);
      expect([...pixels.subarray(0, 4)]).toEqual([0, 0, 255, 255]);
    } finally {
      server.stop();
    }
  });

  test('devuelve la geometría de página con CropBox, rotación y UserUnit', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, {
          'Content-Type': 'application/pdf',
          'X-Document-Name': encodeURIComponent('geometria.pdf'),
        }),
        body: buildGeometricPagePdf(),
      });
      expect(upload.status).toBe(200);
      const summary = (await upload.json()) as { id: string };
      const page = await fetch(`${server.origin}/api/documents/${summary.id}/pages/0?side=100`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(page.status).toBe(200);
      expect(page.headers.get('x-page-crop-box')).toBe('10 20 110 70');
      expect(page.headers.get('x-page-rotation')).toBe('90');
      expect(page.headers.get('x-page-user-unit')).toBe('2');
      expect(page.headers.get('x-page-width-points')).toBe('100');
      expect(page.headers.get('x-page-height-points')).toBe('200');
    } finally {
      server.stop();
    }
  });

  test('aplica los límites de tamaño, páginas y laterales pedidos', async () => {
    const pdf = buildTwoPageColorsPdf();
    const server = await createViewerServer({
      token: 'token-de-prueba',
      maxUploadBytes: pdf.byteLength + 10,
      maxRenderSide: 180,
      maxDocuments: 1,
    });
    try {
      const tooBig = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'application/pdf' }),
        body: new Uint8Array(pdf.byteLength + 100).fill(65),
      });
      expect(tooBig.status).toBe(413);
      const id = await openTwoPage(server);
      const second = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'application/pdf' }),
        body: buildTwoPageColorsPdf(),
      });
      expect(second.status).toBe(429);
      const hugeSide = await fetch(`${server.origin}/api/documents/${id}/pages/0?side=99999`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(hugeSide.status).toBe(200);
      expect(Number(hugeSide.headers.get('x-page-width'))).toBeLessThanOrEqual(180);
      const tinySide = await fetch(`${server.origin}/api/documents/${id}/pages/0?side=0`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(tinySide.status).toBe(200);
      expect(
        Math.max(
          Number(tinySide.headers.get('x-page-width')),
          Number(tinySide.headers.get('x-page-height')),
        ),
      ).toBeGreaterThanOrEqual(32);
      const missingPage = await fetch(`${server.origin}/api/documents/${id}/pages/9`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(missingPage.status).toBe(404);
      const deleted = await fetch(`${server.origin}/api/documents/${id}`, {
        method: 'DELETE',
        headers: authHeaders(server),
      });
      expect(deleted.status).toBe(204);
      const gone = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(gone.status).toBe(404);
    } finally {
      server.stop();
    }
  });

  test('reemplazar con DELETE permite más de ocho aperturas encadenadas', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      let previous: string | undefined;
      for (let index = 0; index < 10; index += 1) {
        if (previous !== undefined) {
          const deleted = await fetch(`${server.origin}/api/documents/${previous}`, {
            method: 'DELETE',
            headers: authHeaders(server),
          });
          expect(deleted.status).toBe(204);
        }
        previous = await openTwoPage(server);
      }
      expect(previous).toBeDefined();
    } finally {
      server.stop();
    }
  });

  test('reserva plaza y bytes antes de leer: dos subidas simultáneas no superan el cupo', async () => {
    const pdf = buildTwoPageColorsPdf();
    const documentsServer = await createViewerServer({
      token: 'token-de-prueba',
      maxDocuments: 1,
    });
    try {
      const upload = () =>
        fetch(`${documentsServer.origin}/api/documents`, {
          method: 'POST',
          headers: authHeaders(documentsServer, { 'Content-Type': 'application/pdf' }),
          body: pdf,
        });
      const statuses = (await Promise.all([upload(), upload()])).map((response) => response.status);
      expect(statuses.sort((a, b) => a - b)).toEqual([200, 429]);
    } finally {
      documentsServer.stop();
    }
    const bytesServer = await createViewerServer({
      token: 'token-de-prueba',
      maxDocuments: 4,
      maxTotalBytes: pdf.byteLength + 10,
    });
    try {
      const upload = () =>
        fetch(`${bytesServer.origin}/api/documents`, {
          method: 'POST',
          headers: authHeaders(bytesServer, { 'Content-Type': 'application/pdf' }),
          body: pdf,
        });
      const statuses = (await Promise.all([upload(), upload()])).map((response) => response.status);
      expect(statuses.sort((a, b) => a - b)).toEqual([200, 429]);
    } finally {
      bytesServer.stop();
    }
  });

  test('cerrar el documento durante un dibujo responde 410 de forma determinista', async () => {
    const channel = new BroadcastChannel('tarteso-render-test');
    const server = await createViewerServer({
      token: 'token-de-prueba',
      createWorker: () =>
        new Worker(new URL('./controlled-render-worker.ts', import.meta.url).href),
    });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'application/pdf' }),
        body: buildTwoPageColorsPdf(),
      });
      expect(upload.status).toBe(200);
      const { id } = (await upload.json()) as { id: string };
      const renderStarted = new Promise<void>((resolve) => {
        channel.onmessage = () => resolve();
      });
      const render = fetch(`${server.origin}/api/documents/${id}/pages/0?side=800`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      await renderStarted;
      const deleted = await fetch(`${server.origin}/api/documents/${id}`, {
        method: 'DELETE',
        headers: authHeaders(server),
      });
      expect(deleted.status).toBe(204);
      const response = await render;
      expect(response.status).toBe(410);
      await response.arrayBuffer();
    } finally {
      channel.close();
      server.stop();
    }
  }, 10_000);

  test('mantiene abierta una conexión más de diez segundos con latencia controlada', async () => {
    const server = await createViewerServer({
      token: 'token-de-prueba',
      pageTimeLimitMs: 11_000,
      maxWorkersPerWorker: 1,
      createWorker: () => new Worker(new URL('./slow-engine-worker.ts', import.meta.url).href),
    });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'application/pdf' }),
        body: buildTwoPageColorsPdf(),
      });
      expect(upload.status).toBe(200);
      const { id } = (await upload.json()) as { id: string };
      const started = performance.now();
      const response = await fetch(`${server.origin}/api/documents/${id}/pages/0?side=400`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      const elapsed = performance.now() - started;
      expect(response.status).toBe(200);
      expect(elapsed).toBeGreaterThan(10_000);
      await response.arrayBuffer();
    } finally {
      server.stop();
    }
  }, 25_000);
  test('las sesiones inactivas caducan y liberan el cupo', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba', sessionIdleMs: 70 });
    try {
      const id = await openTwoPage(server);
      await Bun.sleep(30);
      const active = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(active.status).toBe(200);
      await Bun.sleep(35);
      const stillActive = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(stillActive.status).toBe(200);
      await Bun.sleep(100);
      const gone = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(gone.status).toBe(404);
      const replacement = await openTwoPage(server);
      expect(replacement).toBeString();
    } finally {
      server.stop();
    }
  });

  test('no caduca una sesión con peticiones activas o en cola', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba', sessionIdleMs: 60 });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'application/pdf' }),
        body: buildSlowAndFastPdf(50_000),
      });
      expect(upload.status).toBe(200);
      const { id } = (await upload.json()) as { id: string };
      const heavy = fetch(`${server.origin}/api/documents/${id}/pages/0?side=800`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      await Bun.sleep(100);
      const queued = fetch(`${server.origin}/api/documents/${id}/pages/0?side=800`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      const responses = await Promise.all([heavy, queued]);
      for (const response of responses) {
        expect(response.status).toBe(200);
        await response.arrayBuffer();
      }
      const alive = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(alive.status).toBe(200);
      await Bun.sleep(120);
      const gone = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(gone.status).toBe(404);
    } finally {
      server.stop();
    }
  }, 20_000);

  test('las recuperaciones concurrentes comparten apertura y cuota', async () => {
    const pdf = buildTwoPageColorsPdf();
    const server = await createViewerServer({
      token: 'token-de-prueba',
      maxDocuments: 2,
      maxTotalBytes: pdf.length * 2,
    });
    try {
      const upload = () =>
        fetch(`${server.origin}/api/documents`, {
          method: 'POST',
          headers: authHeaders(server, {
            'Content-Type': 'application/pdf',
            'X-Document-Name': encodeURIComponent('recuperado.pdf'),
          }),
          body: pdf,
        });
      const first = await upload();
      expect(first.status).toBe(200);
      const { id } = (await first.json()) as { id: string };
      const deleted = await fetch(`${server.origin}/api/documents/${id}`, {
        method: 'DELETE',
        headers: authHeaders(server),
      });
      expect(deleted.status).toBe(204);
      const recover = () =>
        fetch(`${server.origin}/api/documents/${id}/recover`, {
          method: 'POST',
          headers: authHeaders(server, {
            'Content-Type': 'application/pdf',
            'X-Document-Name': encodeURIComponent('recuperado.pdf'),
          }),
          body: pdf,
        });
      const recovered = await Promise.all([recover(), recover()]);
      expect(recovered.map((response) => response.status)).toEqual([200, 200]);
      const page = await fetch(`${server.origin}/api/documents/${id}/pages/0?side=128`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(page.status).toBe(200);
      await page.arrayBuffer();
      const removed = await fetch(`${server.origin}/api/documents/${id}`, {
        method: 'DELETE',
        headers: authHeaders(server),
      });
      expect(removed.status).toBe(204);
      const uploads = await Promise.all([upload(), upload()]);
      expect(uploads.map((response) => response.status).sort((a, b) => a - b)).toEqual([200, 200]);
    } finally {
      server.stop();
    }
  }, 20_000);

  test('recupera el documento caducado conservando su identificador', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba', sessionIdleMs: 30 });
    try {
      const pdf = buildTwoPageColorsPdf();
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, {
          'Content-Type': 'application/pdf',
          'X-Document-Name': encodeURIComponent('recuperado.pdf'),
        }),
        body: pdf,
      });
      expect(upload.status).toBe(200);
      const { id } = (await upload.json()) as { id: string };
      await Bun.sleep(70);
      const gone = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(gone.status).toBe(404);
      const recovered = await fetch(`${server.origin}/api/documents/${id}/recover`, {
        method: 'POST',
        headers: authHeaders(server, {
          'Content-Type': 'application/pdf',
          'X-Document-Name': encodeURIComponent('recuperado.pdf'),
        }),
        body: pdf,
      });
      expect(recovered.status).toBe(200);
      const summary = (await recovered.json()) as { id: string; name: string; pageCount: number };
      expect(summary.id).toBe(id);
      expect(summary.name).toBe('recuperado.pdf');
      expect(summary.pageCount).toBe(2);
      const alive = await fetch(`${server.origin}/api/documents/${id}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(alive.status).toBe(200);
      const page = await fetch(`${server.origin}/api/documents/${id}/pages/1?side=64`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(page.status).toBe(200);
      await page.arrayBuffer();
    } finally {
      server.stop();
    }
  });

  test('rechaza contenido que no es un PDF y rutas arbitrarias', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const invalid = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'application/pdf' }),
        body: 'esto no es un pdf',
      });
      expect(invalid.status).toBe(422);
      const invalidBody = (await invalid.json()) as { error: string };
      expect(invalidBody.error.length).toBeGreaterThan(0);
      for (const path of [
        '/brand/%2e%2e/package.json',
        '/app/%2e%2e/server.ts',
        '/app/server.ts',
        '/api/documents/%2e%2e/pages/0',
        '/api/documents/desconocido/pages/0?side=100',
        '/api/no-existe',
        '/styles/..%2fstyle.css',
        '/styles/desconocido.css',
      ]) {
        const response = await fetch(`${server.origin}${path}`, {
          headers: { 'X-Tarteso-Token': server.token },
        });
        expect(response.status).toBe(404);
      }
      const wrongType = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: authHeaders(server, { 'Content-Type': 'text/html' }),
        body: '<script>alert(1)</script>',
      });
      expect(wrongType.status).toBe(415);
    } finally {
      server.stop();
    }
  });
});
