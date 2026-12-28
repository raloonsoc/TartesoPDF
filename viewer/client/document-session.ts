import { type DocumentSummary, type RenderedPage, ViewerApiError, type ViewerApi } from './api.ts';
import type { OpenableFile } from './document-open.ts';

export type SessionApi = Pick<
  ViewerApi,
  'request' | 'renderPage' | 'readDocument' | 'recoverDocument' | 'deleteDocument'
>;

export type DocumentSessionOptions = {
  readonly renewIntervalMs?: number;
  readonly recoveryCooldownMs?: number;
  readonly now?: () => number;
};

export const SESSION_RENEW_INTERVAL_MS = 20_000;
const MAX_RECOVERY_ATTEMPTS = 3;
const RECOVERY_COOLDOWN_MS = 1_000;

function isNotFound(error: unknown): boolean {
  return error instanceof ViewerApiError && error.status === 404;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function documentIdFromPath(path: string): string | undefined {
  const prefix = '/api/documents/';
  if (!path.startsWith(prefix)) return undefined;
  const rest = path.slice(prefix.length);
  const slash = rest.indexOf('/');
  const encoded = slash < 0 ? rest : rest.slice(0, slash);
  if (encoded.length === 0) return undefined;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return undefined;
  }
}

export class DocumentSession {
  private summary: DocumentSummary | undefined;
  private source: OpenableFile | undefined;
  private generation = 0;
  private renewTimer: ReturnType<typeof setTimeout> | undefined;
  private renewing = false;
  private renewToken = 0;
  private paused = false;
  private recovery: Promise<boolean> | undefined;
  private recoveryAbort: AbortController | undefined;
  private recoveryAttempts = 0;
  private recoveryBlockedUntil = 0;
  private readonly renewIntervalMs: number;
  private readonly recoveryCooldownMs: number;
  private readonly now: () => number;

  constructor(
    private readonly api: SessionApi,
    options: DocumentSessionOptions = {},
  ) {
    this.renewIntervalMs = options.renewIntervalMs ?? SESSION_RENEW_INTERVAL_MS;
    this.recoveryCooldownMs = options.recoveryCooldownMs ?? RECOVERY_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  get current(): DocumentSummary | undefined {
    return this.summary;
  }

  setDocument(summary: DocumentSummary, source: OpenableFile): void {
    this.cancelRecovery();
    this.generation += 1;
    this.summary = summary;
    this.source = source;
    this.paused = false;
    this.renewing = false;
    this.renewToken += 1;
    this.recoveryAttempts = 0;
    this.recoveryBlockedUntil = 0;
    this.scheduleRenew();
  }

  clearDocument(): void {
    this.cancelRecovery();
    this.generation += 1;
    this.summary = undefined;
    this.source = undefined;
    this.paused = false;
    this.renewing = false;
    this.renewToken += 1;
    this.recoveryAttempts = 0;
    this.recoveryBlockedUntil = 0;
    this.clearRenewTimer();
  }

  pause(): void {
    this.paused = true;
    this.renewToken += 1;
    this.renewing = false;
    this.clearRenewTimer();
  }

  resume(): void {
    if (this.summary === undefined) return;
    this.paused = false;
    this.clearRenewTimer();
    this.renewToken += 1;
    this.renewing = false;
    void this.renew();
  }

  async request(path: string, signal?: AbortSignal): Promise<Response> {
    const response = await this.api.request(path, signal);
    if (response.status !== 404) return response;
    const expectedId = documentIdFromPath(path);
    if (expectedId === undefined || this.summary?.id !== expectedId) return response;
    if (!(await this.documentMissing(expectedId, signal))) return response;
    const recovered = await this.ensureRecovered(expectedId);
    if (!recovered) return response;
    return this.api.request(path, signal);
  }

  async renderPage(page: number, side: number, signal?: AbortSignal): Promise<RenderedPage> {
    const id = this.summary?.id;
    if (id === undefined) throw new ViewerApiError('No hay documento abierto', 404);
    try {
      return await this.api.renderPage(id, page, side, signal);
    } catch (error) {
      if (!isNotFound(error)) throw error;
      if (!(await this.documentMissing(id, signal))) throw error;
      const recovered = await this.ensureRecovered(id);
      if (!recovered) throw error;
      return this.api.renderPage(id, page, side, signal);
    }
  }

  private async documentMissing(id: string, signal?: AbortSignal): Promise<boolean> {
    try {
      await this.api.readDocument(id, signal);
      return false;
    } catch (error) {
      if (isAbortError(error)) throw error;
      return isNotFound(error);
    }
  }

  private async renew(): Promise<void> {
    const summary = this.summary;
    if (summary === undefined || this.paused || this.renewing) return;
    const generation = this.generation;
    const token = ++this.renewToken;
    this.renewing = true;
    try {
      await this.api.readDocument(summary.id);
    } catch (error) {
      if (token === this.renewToken && generation === this.generation && isNotFound(error)) {
        await this.ensureRecovered(summary.id);
      }
    } finally {
      if (token === this.renewToken && generation === this.generation) {
        this.renewing = false;
        this.scheduleRenew();
      }
    }
  }

  private scheduleRenew(): void {
    this.clearRenewTimer();
    if (this.paused || this.summary === undefined || this.renewIntervalMs <= 0) return;
    const generation = this.generation;
    this.renewTimer = setTimeout(() => {
      this.renewTimer = undefined;
      if (generation !== this.generation) return;
      void this.renew();
    }, this.renewIntervalMs);
  }

  private clearRenewTimer(): void {
    if (this.renewTimer === undefined) return;
    clearTimeout(this.renewTimer);
    this.renewTimer = undefined;
  }

  private cancelRecovery(): void {
    this.recoveryAbort?.abort();
    this.recoveryAbort = undefined;
    this.recovery = undefined;
  }

  private async deleteAbandoned(expectedId: string): Promise<void> {
    if (this.summary?.id === expectedId) return;
    await this.api.deleteDocument(expectedId).catch(() => undefined);
  }

  private ensureRecovered(expectedId: string): Promise<boolean> {
    if (this.summary?.id !== expectedId) return Promise.resolve(false);
    if (this.recovery !== undefined) return this.recovery;
    if (this.recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) {
      if (this.now() < this.recoveryBlockedUntil) return Promise.resolve(false);
      this.recoveryAttempts = 0;
      this.recoveryBlockedUntil = 0;
    }
    const source = this.source;
    if (source === undefined) return Promise.resolve(false);
    const generation = this.generation;
    const documentName = this.summary.name;
    this.recoveryAttempts += 1;
    const controller = new AbortController();
    this.recoveryAbort = controller;
    const recovery = (async (): Promise<boolean> => {
      let posted = false;
      try {
        const bytes = await source.arrayBuffer();
        if (generation !== this.generation || this.summary?.id !== expectedId) return false;
        posted = true;
        const recovered = await this.api.recoverDocument(
          expectedId,
          bytes,
          documentName,
          controller.signal,
        );
        if (generation !== this.generation || this.summary?.id !== expectedId) {
          if (posted) await this.deleteAbandoned(expectedId);
          return false;
        }
        this.recoveryAttempts = 0;
        this.recoveryBlockedUntil = 0;
        this.summary = recovered;
        return true;
      } catch (error) {
        if (generation !== this.generation) {
          if (posted) await this.deleteAbandoned(expectedId);
          return false;
        }
        if (isAbortError(error)) return false;
        if (this.recoveryAttempts >= MAX_RECOVERY_ATTEMPTS) {
          this.recoveryBlockedUntil = this.now() + this.recoveryCooldownMs;
        }
        return false;
      } finally {
        if (this.recoveryAbort === controller) {
          this.recoveryAbort = undefined;
          this.recovery = undefined;
        }
      }
    })();
    this.recovery = recovery;
    return recovery;
  }
}
