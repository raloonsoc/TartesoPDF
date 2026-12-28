import { availableParallelism } from 'node:os';
import { DocumentError, PageError } from '../src/render/open-document.ts';
import { QUEUE_TIME_LIMIT_MS, WORKER_RESPONSE_GRACE_MS } from './limits.ts';
import {
  type EngineLimits,
  isWorkerRenderResult,
  isWorkerResponse,
  type WorkerOpenResult,
  type WorkerRenderResult,
  type WorkerRequest,
  type WorkerResponse,
} from './worker-protocol.ts';

export class EngineBusyError extends Error {
  override readonly name = 'EngineBusyError';
}

export class EngineTimeoutError extends Error {
  override readonly name = 'EngineTimeoutError';
}

export class DocumentClosedError extends Error {
  override readonly name = 'DocumentClosedError';
}

type DocumentSource = {
  readonly bytes: Uint8Array;
  readonly limits: EngineLimits;
};

type Job = {
  readonly id: number;
  readonly op: string;
  readonly docId: string;
  readonly payload: unknown;
  bytes: Uint8Array | undefined;
  limits: EngineLimits | undefined;
  readonly resolve: (result: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly signal: AbortSignal | undefined;
  abortListener: (() => void) | undefined;
  queueTimer: ReturnType<typeof setTimeout> | undefined;
  responseTimer: ReturnType<typeof setTimeout> | undefined;
  settled: boolean;
  cancelled: boolean;
  running: boolean;
  includedBytes: boolean;
};

type WorkerSlot = {
  worker: Worker;
  readonly docs: Set<string>;
  readonly queue: Job[];
  running: Job | undefined;
  closeListener: ((event: CloseEvent) => void) | undefined;
};

export type EnginePoolOptions = {
  readonly workerCount?: number;
  readonly maxQueuePerWorker?: number;
  readonly queueTimeLimitMs?: number;
  readonly responseTimeoutMs?: number;
  readonly maxWorkersPerWorker?: number;
  readonly createWorker?: () => Worker;
};

const DEFAULT_WORKER_COUNT = 2;
const DEFAULT_MAX_QUEUE_PER_WORKER = 32;
const MIN_JOB_TIMEOUT_MS = 1000;

function abortError(): Error {
  const error = new Error('Petición cancelada');
  error.name = 'AbortError';
  return error;
}

function errorFrom(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(String(value));
}

function isCloneError(error: Error): boolean {
  return error.name === 'DataCloneError';
}

function deserializeError(data: { readonly name: string; readonly message: string }): Error {
  if (data.name === 'PageError') return new PageError(data.message);
  if (data.name === 'DocumentError') return new DocumentError(data.message);
  const error = new Error(data.message);
  error.name = data.name;
  return error;
}

function isOpenResult(value: unknown): value is WorkerOpenResult {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'pageCount' in value &&
    typeof value.pageCount === 'number' &&
    Number.isInteger(value.pageCount) &&
    value.pageCount >= 0
  );
}

export class EnginePool {
  private readonly workerCount: number;
  private readonly maxQueuePerWorker: number;
  private readonly queueTimeLimitMs: number;
  private readonly responseTimeoutMs: number | undefined;
  private readonly maxWorkersPerWorker: number;
  private readonly createWorker: () => Worker;
  private readonly slots: WorkerSlot[] = [];
  private readonly documents = new Map<string, DocumentSource>();
  private nextJobId = 1;

  constructor(options: EnginePoolOptions = {}) {
    this.workerCount = Math.max(1, options.workerCount ?? DEFAULT_WORKER_COUNT);
    this.maxQueuePerWorker = Math.max(1, options.maxQueuePerWorker ?? DEFAULT_MAX_QUEUE_PER_WORKER);
    this.queueTimeLimitMs = Math.max(0, options.queueTimeLimitMs ?? QUEUE_TIME_LIMIT_MS);
    this.responseTimeoutMs = options.responseTimeoutMs;
    const cores = Math.max(1, availableParallelism());
    this.maxWorkersPerWorker = Math.max(
      1,
      options.maxWorkersPerWorker ?? Math.max(1, Math.floor((cores - 1) / this.workerCount)),
    );
    this.createWorker =
      options.createWorker ??
      (() => new Worker(new URL('./engine-worker.ts', import.meta.url).href));
  }

  async openDocument(
    docId: string,
    bytes: Uint8Array,
    limits: EngineLimits,
    signal?: AbortSignal,
  ): Promise<number> {
    this.ensureSlots();
    if (this.documents.has(docId)) {
      throw new Error(`El documento ${docId} ya está abierto en el motor`);
    }
    const effective: EngineLimits = {
      ...limits,
      maxWorkers: limits.maxWorkers ?? this.maxWorkersPerWorker,
    };
    this.documents.set(docId, { bytes, limits: effective });
    try {
      const slot = this.leastLoadedSlot();
      const result = await this.enqueue(slot, 'open', docId, undefined, bytes, effective, signal);
      if (!isOpenResult(result)) throw new Error('Respuesta de apertura no válida');
      return result.pageCount;
    } catch (error) {
      this.closeDocument(docId);
      throw error;
    }
  }

  async renderPage(
    docId: string,
    page: number,
    side: number,
    signal?: AbortSignal,
  ): Promise<WorkerRenderResult> {
    const result = await this.call(docId, 'render', { page, side }, signal);
    if (!isWorkerRenderResult(result)) throw new Error('Respuesta de página no válida');
    return result;
  }

  async call(
    docId: string,
    operation: string,
    payload: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    this.ensureSlots();
    const source = this.documents.get(docId);
    if (source === undefined) {
      throw new DocumentClosedError(`El documento ${docId} no está abierto en el motor`);
    }
    const slot = this.leastLoadedSlot();
    return this.enqueue(slot, operation, docId, payload, undefined, undefined, signal);
  }

  closeDocument(docId: string): void {
    this.documents.delete(docId);
    const error = new DocumentClosedError('El documento se ha cerrado durante la petición');
    for (const slot of this.slots) {
      slot.docs.delete(docId);
      if (slot.running !== undefined && slot.running.docId === docId) {
        const running = slot.running;
        running.cancelled = true;
        this.rejectJob(running, error);
        this.cleanupJob(running, true);
      }
      for (let index = slot.queue.length - 1; index >= 0; index -= 1) {
        const job = slot.queue[index];
        if (job === undefined || job.docId !== docId) continue;
        slot.queue.splice(index, 1);
        job.cancelled = true;
        this.rejectJob(job, error);
        this.cleanupJob(job);
      }
      this.sendClose(slot, docId);
    }
  }

  stop(): void {
    for (const slot of this.slots) {
      if (slot.running !== undefined) {
        this.rejectJob(slot.running, new Error('El servidor del visor se ha detenido'));
        this.cleanupJob(slot.running);
        slot.running = undefined;
      }
      for (const job of slot.queue) {
        this.rejectJob(job, new Error('El servidor del visor se ha detenido'));
        this.cleanupJob(job);
      }
      slot.queue.length = 0;
      this.detachWorker(slot, slot.worker);
      void slot.worker.terminate();
    }
    this.slots.length = 0;
    this.documents.clear();
  }

  private ensureSlots(): void {
    if (this.slots.length > 0) return;
    for (let index = 0; index < this.workerCount; index += 1) {
      const worker = this.createWorker();
      const slot: WorkerSlot = {
        worker,
        docs: new Set(),
        queue: [],
        running: undefined,
        closeListener: undefined,
      };
      this.attachWorker(slot, worker);
      this.slots.push(slot);
    }
  }

  private attachWorker(slot: WorkerSlot, worker: Worker): void {
    worker.onmessage = (event) => {
      if (slot.worker !== worker) return;
      const data: unknown = event.data;
      if (!isWorkerResponse(data)) {
        this.handleWorkerError(slot, new Error('Respuesta del trabajador no válida'));
        return;
      }
      this.handleResponse(slot, data);
    };
    worker.onmessageerror = () => {
      if (slot.worker !== worker) return;
      this.handleWorkerError(slot, new Error('Mensaje del trabajador no válido'));
    };
    worker.onerror = (event) => {
      if (slot.worker !== worker) return;
      this.handleWorkerError(slot, new Error(event.message || 'Fallo del trabajador'));
    };
    const closeListener = (event: CloseEvent): void => {
      if (slot.worker !== worker || slot.closeListener !== closeListener) return;
      this.handleWorkerError(
        slot,
        new Error(`El trabajador se ha cerrado inesperadamente (${event.code})`),
      );
    };
    slot.closeListener = closeListener;
    worker.addEventListener('close', closeListener);
  }

  private detachWorker(slot: WorkerSlot, worker: Worker): void {
    if (slot.closeListener !== undefined) {
      worker.removeEventListener('close', slot.closeListener);
      slot.closeListener = undefined;
    }
    worker.onmessage = null;
    worker.onmessageerror = null;
    worker.onerror = null;
  }

  private replaceWorker(slot: WorkerSlot, failed: Worker): void {
    this.detachWorker(slot, failed);
    void failed.terminate();
    slot.docs.clear();
    const worker = this.createWorker();
    slot.worker = worker;
    this.attachWorker(slot, worker);
  }

  private sendClose(slot: WorkerSlot, docId: string): void {
    const message: WorkerRequest = { id: 0, op: 'close', docId };
    try {
      slot.worker.postMessage(message);
    } catch (error) {
      this.handleWorkerError(slot, errorFrom(error));
    }
  }

  private leastLoadedSlot(): WorkerSlot {
    let best: WorkerSlot | undefined;
    let bestLoad = Number.POSITIVE_INFINITY;
    for (const slot of this.slots) {
      const load = slot.queue.length + (slot.running === undefined ? 0 : 1);
      if (load < bestLoad) {
        best = slot;
        bestLoad = load;
      }
    }
    if (best === undefined) throw new Error('No hay trabajadores del motor disponibles');
    return best;
  }

  private enqueue(
    slot: WorkerSlot,
    op: string,
    docId: string,
    payload: unknown,
    bytes: Uint8Array | undefined,
    limits: EngineLimits | undefined,
    signal: AbortSignal | undefined,
  ): Promise<unknown> {
    if (signal?.aborted === true) return Promise.reject(abortError());
    if (slot.queue.length >= this.maxQueuePerWorker) {
      return Promise.reject(new EngineBusyError('El visor está ocupado; inténtalo de nuevo'));
    }
    return new Promise<unknown>((resolve, reject) => {
      const job: Job = {
        id: this.nextJobId++,
        op,
        docId,
        payload,
        bytes,
        limits,
        resolve,
        reject,
        signal,
        abortListener: undefined,
        queueTimer: undefined,
        responseTimer: undefined,
        settled: false,
        cancelled: false,
        running: false,
        includedBytes: false,
      };
      if (signal !== undefined) {
        const listener = (): void => {
          this.abortJob(slot, job);
        };
        job.abortListener = listener;
        signal.addEventListener('abort', listener, { once: true });
      }
      if (this.queueTimeLimitMs > 0) {
        job.queueTimer = setTimeout(() => {
          this.timeoutQueuedJob(slot, job);
        }, this.queueTimeLimitMs);
      }
      slot.queue.push(job);
      this.pump(slot);
    });
  }

  private abortJob(slot: WorkerSlot, job: Job): void {
    if (job.settled) return;
    job.cancelled = true;
    if (!job.running) {
      const index = slot.queue.indexOf(job);
      if (index >= 0) slot.queue.splice(index, 1);
    }
    this.rejectJob(job, abortError());
    this.cleanupJob(job, job.running);
  }

  private timeoutQueuedJob(slot: WorkerSlot, job: Job): void {
    if (job.settled || job.running) return;
    const index = slot.queue.indexOf(job);
    if (index >= 0) slot.queue.splice(index, 1);
    job.cancelled = true;
    this.rejectJob(job, new EngineTimeoutError('Tiempo de espera en cola agotado'));
    this.cleanupJob(job);
  }

  private timeoutRunningJob(slot: WorkerSlot, job: Job): void {
    if (slot.running !== job) return;
    this.handleWorkerError(slot, new EngineTimeoutError('El trabajador no respondió a tiempo'));
  }

  private pump(slot: WorkerSlot): void {
    if (slot.running !== undefined) return;
    while (slot.queue.length > 0) {
      const job = slot.queue.shift();
      if (job === undefined) break;
      if (job.settled || job.cancelled) {
        this.cleanupJob(job);
        continue;
      }
      this.startJob(slot, job);
      if (slot.running !== undefined) return;
    }
  }

  private startJob(slot: WorkerSlot, job: Job): void {
    if (job.queueTimer !== undefined) {
      clearTimeout(job.queueTimer);
      job.queueTimer = undefined;
    }
    let timeoutLimit: number;
    if (job.op === 'open' && job.bytes !== undefined && job.limits !== undefined) {
      job.includedBytes = true;
      timeoutLimit = job.limits.maxOpenMilliseconds;
    } else {
      const source = this.documents.get(job.docId);
      if (source === undefined) {
        this.rejectJob(
          job,
          new DocumentClosedError(`El documento ${job.docId} no está abierto en el motor`),
        );
        this.cleanupJob(job);
        return;
      }
      timeoutLimit = source.limits.pageMilliseconds;
      if (!slot.docs.has(job.docId)) {
        job.bytes = source.bytes;
        job.limits = source.limits;
        job.includedBytes = true;
        timeoutLimit += source.limits.maxOpenMilliseconds;
      }
    }
    if (job.includedBytes && (job.bytes === undefined || job.limits === undefined)) {
      this.rejectJob(job, new Error('Faltan los bytes del documento para el trabajador'));
      this.cleanupJob(job);
      return;
    }
    const message: WorkerRequest = {
      id: job.id,
      op: job.op,
      docId: job.docId,
      ...(job.payload !== undefined ? { payload: job.payload } : {}),
      ...(job.includedBytes && job.bytes !== undefined && job.limits !== undefined
        ? { bytes: job.bytes, limits: job.limits }
        : {}),
    };
    job.running = true;
    slot.running = job;
    try {
      slot.worker.postMessage(message);
    } catch (error) {
      const failure = errorFrom(error);
      if (isCloneError(failure)) {
        slot.running = undefined;
        job.running = false;
        this.rejectJob(job, failure);
        this.cleanupJob(job);
        return;
      }
      this.handleWorkerError(slot, failure);
      return;
    }
    if (slot.running === job) {
      const timeoutMs =
        this.responseTimeoutMs ??
        Math.max(MIN_JOB_TIMEOUT_MS, timeoutLimit + WORKER_RESPONSE_GRACE_MS);
      job.responseTimer = setTimeout(() => {
        this.timeoutRunningJob(slot, job);
      }, timeoutMs);
    }
  }

  private handleResponse(slot: WorkerSlot, response: WorkerResponse): void {
    if (response.id === 0) return;
    const job = slot.running;
    if (job === undefined) return;
    if (job.id !== response.id) {
      this.handleWorkerError(
        slot,
        new Error('La respuesta del trabajador no coincide con el trabajo'),
      );
      return;
    }
    slot.running = undefined;
    if (!job.cancelled) {
      if (response.ok) {
        if (this.documents.has(job.docId)) {
          slot.docs.add(job.docId);
        } else {
          slot.docs.delete(job.docId);
          this.sendClose(slot, job.docId);
        }
        this.resolveJob(job, response.result);
      } else {
        this.rejectJob(job, deserializeError(response.error));
      }
    }
    this.cleanupJob(job);
    this.pump(slot);
  }

  private handleWorkerError(slot: WorkerSlot, error: Error): void {
    const running = slot.running;
    slot.running = undefined;
    if (running !== undefined) {
      this.rejectJob(running, error);
      this.cleanupJob(running);
    }
    while (slot.queue.length > 0) {
      const job = slot.queue.shift();
      if (job === undefined) break;
      this.rejectJob(job, error);
      this.cleanupJob(job);
    }
    this.replaceWorker(slot, slot.worker);
  }

  private resolveJob(job: Job, result: unknown): void {
    if (job.settled) return;
    job.settled = true;
    job.resolve(result);
  }

  private rejectJob(job: Job, error: Error): void {
    if (job.settled) return;
    job.settled = true;
    job.reject(error);
  }

  private cleanupJob(job: Job, keepResponseTimer = false): void {
    if (job.signal !== undefined && job.abortListener !== undefined) {
      job.signal.removeEventListener('abort', job.abortListener);
      job.abortListener = undefined;
    }
    if (job.queueTimer !== undefined) {
      clearTimeout(job.queueTimer);
      job.queueTimer = undefined;
    }
    if (!keepResponseTimer && job.responseTimer !== undefined) {
      clearTimeout(job.responseTimer);
      job.responseTimer = undefined;
    }
  }
}
