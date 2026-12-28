import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type OpenedDocument, openDocument, PageError } from '../src/render/open-document.ts';
import type {
  WorkerErrorData,
  WorkerOpenResult,
  WorkerOperation,
  WorkerRenderResult,
  WorkerRequest,
  WorkerResponse,
} from './worker-protocol.ts';

const documents = new Map<string, OpenedDocument>();
const operations = new Map<string, (document: OpenedDocument, payload: unknown) => unknown>();

function isOperation(value: unknown): value is WorkerOperation {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'name' in value &&
    typeof value.name === 'string' &&
    'run' in value &&
    typeof value.run === 'function'
  );
}

async function loadOperations(): Promise<void> {
  const directory = join(import.meta.dir, 'worker-ops');
  if (!existsSync(directory)) return;
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith('.ts'))
    .sort()) {
    const module: unknown = await import(pathToFileURL(join(directory, file)).href);
    if (typeof module !== 'object' || module === null || !('operations' in module)) {
      throw new Error(`La operación de worker ${file} no exporta operations`);
    }
    if (!Array.isArray(module.operations)) {
      throw new Error(`La operación de worker ${file} no exporta una lista`);
    }
    for (const item of module.operations) {
      if (!isOperation(item)) throw new Error(`Operación de worker no válida en ${file}`);
      operations.set(item.name, item.run);
    }
  }
}

function ensureDocument(request: WorkerRequest): OpenedDocument {
  const existing = documents.get(request.docId);
  if (existing !== undefined) return existing;
  if (request.bytes === undefined || request.limits === undefined) {
    throw new PageError('El documento no está abierto en el trabajador');
  }
  const parallel =
    request.limits.maxWorkers === undefined ? undefined : { maxWorkers: request.limits.maxWorkers };
  const opened =
    parallel === undefined
      ? openDocument(request.bytes, {
          maxOpenMilliseconds: request.limits.maxOpenMilliseconds,
          page: { maxMilliseconds: request.limits.pageMilliseconds },
        })
      : openDocument(request.bytes, {
          maxOpenMilliseconds: request.limits.maxOpenMilliseconds,
          page: { maxMilliseconds: request.limits.pageMilliseconds },
          parallel,
        });
  documents.set(request.docId, opened);
  return opened;
}

function isRenderPayload(
  value: unknown,
): value is { readonly page: number; readonly side: number } {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'page' in value &&
    typeof value.page === 'number' &&
    Number.isInteger(value.page) &&
    value.page >= 0 &&
    'side' in value &&
    typeof value.side === 'number' &&
    Number.isInteger(value.side) &&
    value.side > 0
  );
}

function handleRequest(request: WorkerRequest): unknown {
  if (request.op === 'close') {
    documents.delete(request.docId);
    return null;
  }
  if (request.op === 'open') {
    const document = ensureDocument(request);
    const result: WorkerOpenResult = { pageCount: document.pageCount };
    return result;
  }
  if (request.op === 'render') {
    if (!isRenderPayload(request.payload)) throw new PageError('Petición de página no válida');
    const document = documents.get(request.docId) ?? ensureDocument(request);
    const started = performance.now();
    const rendered = document.renderPage(request.payload.page, request.payload.side);
    const result: WorkerRenderResult = {
      width: rendered.surface.width,
      height: rendered.surface.height,
      widthPoints: rendered.widthPoints,
      heightPoints: rendered.heightPoints,
      cropBox: rendered.cropBox,
      rotation: rendered.rotation,
      userUnit: rendered.userUnit,
      pixels: rendered.surface.pixels,
      renderMs: performance.now() - started,
      partial: rendered.completion.kind === 'partial',
      problemCount: rendered.problemCount,
    };
    return result;
  }
  const operation = operations.get(request.op);
  if (operation === undefined) throw new PageError(`Operación desconocida: ${request.op}`);
  const document = documents.get(request.docId) ?? ensureDocument(request);
  return operation(document, request.payload);
}

function serializeError(error: unknown): WorkerErrorData {
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: 'Error', message: 'Error desconocido en el trabajador' };
}

function handleMessage(data: WorkerRequest): void {
  try {
    const result = handleRequest(data);
    const response: WorkerResponse = { id: data.id, ok: true, result };
    self.postMessage(response);
  } catch (error) {
    const response: WorkerResponse = { id: data.id, ok: false, error: serializeError(error) };
    self.postMessage(response);
  }
}

let operationsReady = false;
const pendingRequests: WorkerRequest[] = [];

self.onmessage = (event) => {
  const data: unknown = event.data;
  if (!isWorkerRequest(data)) return;
  if (!operationsReady) {
    pendingRequests.push(data);
    return;
  }
  handleMessage(data);
};

await loadOperations();
operationsReady = true;
for (const request of pendingRequests) handleMessage(request);
pendingRequests.length = 0;

function isWorkerRequest(value: unknown): value is WorkerRequest {
  if (typeof value !== 'object' || value === null) return false;
  if (!('id' in value) || typeof value.id !== 'number') return false;
  if (!('op' in value) || typeof value.op !== 'string') return false;
  if (!('docId' in value) || typeof value.docId !== 'string') return false;
  if ('bytes' in value && value.bytes !== undefined && !(value.bytes instanceof Uint8Array)) {
    return false;
  }
  if ('limits' in value && value.limits !== undefined) {
    if (typeof value.limits !== 'object' || value.limits === null) return false;
    if (
      !('maxOpenMilliseconds' in value.limits) ||
      typeof value.limits.maxOpenMilliseconds !== 'number' ||
      !('pageMilliseconds' in value.limits) ||
      typeof value.limits.pageMilliseconds !== 'number'
    ) {
      return false;
    }
    if (
      'maxWorkers' in value.limits &&
      value.limits.maxWorkers !== undefined &&
      (typeof value.limits.maxWorkers !== 'number' ||
        !Number.isInteger(value.limits.maxWorkers) ||
        value.limits.maxWorkers < 1)
    ) {
      return false;
    }
  }
  return true;
}
