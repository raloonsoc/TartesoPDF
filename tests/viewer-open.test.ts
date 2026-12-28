import { describe, expect, test } from 'bun:test';
import { ViewerApi } from '../viewer/client/api.ts';
import {
  createDocumentOpener,
  MAX_CLIENT_UPLOAD_BYTES,
  openDocumentReplacing,
  validateUploadFile,
} from '../viewer/client/document-open.ts';
import { fitPageZoom, fitWidthZoom, fitZoom } from '../viewer/client/layout.ts';
import { previewStatus, renderedStatus } from '../viewer/client/status.ts';
import { createViewerServer } from '../viewer/server.ts';
import { buildTwoPageColorsPdf } from './viewer-fixtures.ts';

function arrayBufferOf(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

function fileOf(
  bytes: Uint8Array,
  name: string,
): {
  readonly name: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
} {
  return {
    name,
    size: bytes.byteLength,
    arrayBuffer: () => Promise.resolve(arrayBufferOf(bytes)),
  };
}

describe('apertura y reemplazo de documentos del visor', () => {
  test('valida el límite de 64 MiB antes de leer el arrayBuffer', async () => {
    let read = false;
    const file = {
      name: 'enorme.pdf',
      size: MAX_CLIENT_UPLOAD_BYTES + 1,
      arrayBuffer: () => {
        read = true;
        return Promise.resolve(new ArrayBuffer(0));
      },
    };
    const calls: string[] = [];
    const api = {
      deleteDocument: () => {
        calls.push('delete');
        return Promise.resolve();
      },
      uploadDocument: () => {
        calls.push('upload');
        return Promise.resolve({ id: 'x', name: 'x', pageCount: 0, size: 0 });
      },
    };
    await expect(openDocumentReplacing(api, 'anterior', file)).rejects.toThrow(/64 MiB/);
    expect(read).toBe(false);
    expect(calls).toEqual([]);
    expect(() => validateUploadFile({ size: MAX_CLIENT_UPLOAD_BYTES + 1 })).toThrow(/64 MiB/);
    expect(MAX_CLIENT_UPLOAD_BYTES).toBe(64 * 1024 * 1024);
  });

  test('libera el documento anterior con DELETE solo después de subir el nuevo', async () => {
    const order: string[] = [];
    const api = {
      deleteDocument: (id: string) => {
        order.push(`delete:${id}`);
        return Promise.resolve();
      },
      uploadDocument: () => {
        order.push('upload');
        return Promise.resolve({ id: 'nuevo', name: 'nuevo.pdf', pageCount: 1, size: 4 });
      },
    };
    const file = {
      name: 'nuevo.pdf',
      size: 4,
      arrayBuffer: () => {
        order.push('arrayBuffer');
        return Promise.resolve(new ArrayBuffer(4));
      },
    };
    const summary = await openDocumentReplacing(api, 'viejo', file);
    expect(summary.id).toBe('nuevo');
    expect(order).toEqual(['arrayBuffer', 'upload', 'delete:viejo']);
  });

  test('si el nuevo PDF no se puede abrir conserva el anterior en el servidor', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const api = new ViewerApi(server.token, {
        baseUrl: server.origin,
        origin: server.origin,
      });
      const oldSummary = await openDocumentReplacing(
        api,
        undefined,
        fileOf(buildTwoPageColorsPdf(), 'bueno.pdf'),
      );
      const broken = fileOf(new TextEncoder().encode('esto no es un PDF'), 'roto.pdf');
      await expect(openDocumentReplacing(api, oldSummary.id, broken)).rejects.toThrow(
        /PDF|documento|fichero/i,
      );
      const stillThere = await api.readDocument(oldSummary.id);
      expect(stillThere.id).toBe(oldSummary.id);
      expect(stillThere.name).toBe('bueno.pdf');
    } finally {
      server.stop();
    }
  });

  test('si no hay cupo para el nuevo conserva el anterior abierto', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba', maxDocuments: 1 });
    try {
      const api = new ViewerApi(server.token, {
        baseUrl: server.origin,
        origin: server.origin,
      });
      const bytes = buildTwoPageColorsPdf();
      const oldSummary = await openDocumentReplacing(api, undefined, fileOf(bytes, 'anterior.pdf'));
      await expect(
        openDocumentReplacing(api, oldSummary.id, fileOf(bytes, 'nuevo.pdf')),
      ).rejects.toMatchObject({ status: 429 });
      const stillThere = await api.readDocument(oldSummary.id);
      expect(stillThere.id).toBe(oldSummary.id);
    } finally {
      server.stop();
    }
  });

  test('reemplazar con cupo para dos documentos libera el anterior tras cada éxito', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba', maxDocuments: 2 });
    try {
      const api = new ViewerApi(server.token, {
        baseUrl: server.origin,
        origin: server.origin,
      });
      const bytes = buildTwoPageColorsPdf();
      let previousId: string | undefined;
      for (let index = 0; index < 6; index += 1) {
        const summary = await openDocumentReplacing(
          api,
          previousId,
          fileOf(bytes, `documento-${index}.pdf`),
        );
        previousId = summary.id;
      }
      if (previousId === undefined) throw new Error('Falta el último documento');
      expect((await api.readDocument(previousId)).id).toBe(previousId);
    } finally {
      server.stop();
    }
  });

  test('la apertura siguiente espera a que la cancelada libere su plaza', async () => {
    const calls: string[] = [];
    const first = new AbortController();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const api = {
      async uploadDocument(_bytes: ArrayBuffer, name: string) {
        calls.push(name);
        if (name === 'A') {
          started.resolve();
          await release.promise;
        }
        return { id: name, name, pageCount: 1, size: 4 };
      },
      async deleteDocument(id: string) {
        calls.push(`borrar ${id}`);
      },
    };
    const open = createDocumentOpener(api);
    const file = (name: string) => ({ name, size: 4, arrayBuffer: async () => new ArrayBuffer(4) });
    const a = open('anterior', file('A'), first.signal);
    await started.promise;
    first.abort();
    const b = open('anterior', file('B'));
    release.resolve();
    await expect(a).rejects.toMatchObject({ name: 'AbortError' });
    await b;
    expect(calls).toEqual(['A', 'borrar A', 'B', 'borrar anterior']);
  });

  test('una apertura cancelada no borra la anterior y limpia la nueva ya subida', async () => {
    const deleted: string[] = [];
    const controller = new AbortController();
    const api = {
      deleteDocument: (id: string) => {
        deleted.push(id);
        return Promise.resolve();
      },
      uploadDocument: () => {
        controller.abort();
        return Promise.resolve({ id: 'nuevo', name: 'nuevo.pdf', pageCount: 1, size: 4 });
      },
    };
    const file = {
      name: 'nuevo.pdf',
      size: 4,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
    };
    await expect(
      openDocumentReplacing(api, 'viejo', file, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(deleted).toEqual(['nuevo']);
  });

  test('si la interfaz ya no acepta el reemplazo limpia el nuevo sin tocar el anterior', async () => {
    const deleted: string[] = [];
    const api = {
      deleteDocument: (id: string) => {
        deleted.push(id);
        return Promise.resolve();
      },
      uploadDocument: () =>
        Promise.resolve({ id: 'nuevo', name: 'nuevo.pdf', pageCount: 1, size: 4 }),
    };
    const file = {
      name: 'nuevo.pdf',
      size: 4,
      arrayBuffer: () => Promise.resolve(new ArrayBuffer(4)),
    };
    await expect(
      openDocumentReplacing(api, 'viejo', file, undefined, () => false),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(deleted).toEqual(['nuevo']);
  });

  test('reemplazar más de ocho veces no agota los documentos del servidor', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const api = new ViewerApi(server.token, {
        baseUrl: server.origin,
        origin: server.origin,
      });
      const bytes = buildTwoPageColorsPdf();
      let previousId: string | undefined;
      const ids: string[] = [];
      for (let index = 0; index < 10; index += 1) {
        const summary = await openDocumentReplacing(
          api,
          previousId,
          fileOf(bytes, `documento-${index}.pdf`),
        );
        previousId = summary.id;
        ids.push(summary.id);
      }
      expect(ids).toHaveLength(10);
      const first = await fetch(`${server.origin}/api/documents/${ids[0] ?? ''}`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(first.status).toBe(404);
      const lastId = ids[9];
      if (lastId === undefined) throw new Error('Falta el último documento');
      const last = await api.readDocument(lastId);
      expect(last.id).toBe(lastId);
    } finally {
      server.stop();
    }
  });

  test('recalcula el ajuste al ancho al recibir la geometría real y no deja Abriendo', () => {
    const initial = fitWidthZoom(900, 595);
    const viewport = { width: 900, height: 700 };
    const square = { widthPoints: 900, heightPoints: 900 };
    const adjusted = fitZoom('width', viewport, square, initial);
    expect(adjusted).toBe(fitWidthZoom(900, 900));
    expect(adjusted).not.toBeCloseTo(initial);
    expect(fitZoom('page', viewport, square, initial)).toBe(fitPageZoom(900, 700, square));
    expect(fitZoom('none', viewport, square, 1.25)).toBe(1.25);
    expect(previewStatus(0, 12)).toContain('Página 1 de 12');
    expect(previewStatus(0, 12)).not.toContain('Abriendo');
    expect(renderedStatus(0, 12, 123.45, false, 0)).toBe('Página 1 de 12 · 123,5 ms');
    expect(renderedStatus(0, 12, 10, true, 2)).toContain('dibujada en parte');
  });
});
