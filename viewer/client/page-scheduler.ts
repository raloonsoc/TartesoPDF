import type { RenderedPage } from './api.ts';
import type { ByteLruCache } from './page-cache.ts';

export type PageSource = {
  render(page: number, side: number, signal: AbortSignal): Promise<RenderedPage>;
};

export type PageNeed = {
  readonly page: number;
  readonly side: number;
};

export type PageSchedulerOptions = {
  readonly source: PageSource;
  readonly cache: ByteLruCache<number, RenderedPage>;
  readonly maxConcurrent?: number;
  readonly previewSide?: number;
  readonly sharpDelayMs?: number;
  readonly onPreview?: (page: number, rendered: RenderedPage) => void;
  readonly onRendered?: (page: number, rendered: RenderedPage) => void;
  readonly onError?: (page: number, error: Error) => void;
  readonly paintedSide?: (page: number) => number | undefined;
};

type RequestKind = 'preview' | 'sharp';

type ActiveRequest = {
  readonly page: number;
  readonly kind: RequestKind;
  readonly side: number;
  readonly controller: AbortController;
  cancelled: boolean;
};

type PendingSharp = {
  readonly side: number;
  readonly token: number;
  readonly handle: ReturnType<typeof setTimeout>;
};

type NextRequest = {
  readonly page: number;
  readonly kind: RequestKind;
  readonly side: number;
};

const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_PREVIEW_SIDE = 420;
const DEFAULT_SHARP_DELAY_MS = 140;

export class PageScheduler {
  private readonly source: PageSource;
  private readonly cache: ByteLruCache<number, RenderedPage>;
  private readonly maxConcurrent: number;
  private readonly previewSide: number;
  private readonly sharpDelayMs: number;
  private readonly onPreview: ((page: number, rendered: RenderedPage) => void) | undefined;
  private readonly onRendered: ((page: number, rendered: RenderedPage) => void) | undefined;
  private readonly onError: ((page: number, error: Error) => void) | undefined;
  private readonly paintedSide: ((page: number) => number | undefined) | undefined;
  private wanted = new Map<number, number>();
  private readonly active = new Map<number, ActiveRequest>();
  private readonly pendingSharp = new Map<number, PendingSharp>();
  private readonly dueSharp = new Map<number, number>();
  private readonly failed = new Map<number, number>();
  private readonly idleWaiters: (() => void)[] = [];
  private timerToken = 0;
  private disposed = false;

  constructor(options: PageSchedulerOptions) {
    this.source = options.source;
    this.cache = options.cache;
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT);
    this.previewSide = Math.max(1, options.previewSide ?? DEFAULT_PREVIEW_SIDE);
    this.sharpDelayMs = Math.max(0, options.sharpDelayMs ?? DEFAULT_SHARP_DELAY_MS);
    this.onPreview = options.onPreview;
    this.onRendered = options.onRendered;
    this.onError = options.onError;
    this.paintedSide = options.paintedSide;
  }

  private resolutionFor(page: number): number {
    const cached = this.cache.peek(page)?.side ?? 0;
    const painted = this.paintedSide?.(page) ?? 0;
    return Math.max(cached, painted);
  }

  update(needs: readonly PageNeed[]): void {
    if (this.disposed) return;
    const next = new Map<number, number>();
    for (const need of needs) {
      if (!Number.isInteger(need.page) || need.page < 0) continue;
      if (!Number.isFinite(need.side) || need.side <= 0) continue;
      next.set(need.page, Math.round(need.side));
    }
    const previous = this.wanted;
    for (const [page, oldSide] of previous) {
      const newSide = next.get(page);
      if (newSide === undefined || newSide !== oldSide) {
        this.cancelPage(page);
        this.failed.delete(page);
      }
    }
    for (const page of next.keys()) {
      if (!previous.has(page)) this.failed.delete(page);
    }
    this.wanted = next;
    this.pump();
  }

  retry(page: number): void {
    if (this.disposed) return;
    this.failed.delete(page);
    this.pump();
  }

  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise((resolve) => {
      this.idleWaiters.push(resolve);
    });
  }

  dispose(): void {
    if (this.disposed) return;
    for (const page of new Set([...this.wanted.keys(), ...this.active.keys()])) {
      this.cancelPage(page);
    }
    this.disposed = true;
    this.wanted.clear();
    this.dueSharp.clear();
    this.failed.clear();
    this.resolveIdle();
  }

  private isIdle(): boolean {
    return (
      this.disposed ||
      (this.active.size === 0 && this.pendingSharp.size === 0 && this.dueSharp.size === 0)
    );
  }

  private resolveIdle(): void {
    if (!this.isIdle()) return;
    while (this.idleWaiters.length > 0) {
      const waiter = this.idleWaiters.shift();
      waiter?.();
    }
  }

  private cancelPage(page: number): void {
    const active = this.active.get(page);
    if (active !== undefined) {
      active.cancelled = true;
      active.controller.abort();
      this.active.delete(page);
    }
    this.cancelSharpWork(page);
    this.failed.delete(page);
  }

  private cancelSharpWork(page: number): void {
    const pending = this.pendingSharp.get(page);
    if (pending !== undefined) {
      clearTimeout(pending.handle);
      this.pendingSharp.delete(page);
    }
    this.dueSharp.delete(page);
  }

  private pump(): void {
    if (this.disposed) return;
    this.scheduleSharpTimers();
    while (this.active.size < this.maxConcurrent) {
      const request = this.nextRequest();
      if (request === undefined) break;
      this.startRequest(request);
    }
    this.resolveIdle();
  }

  private scheduleSharpTimers(): void {
    for (const [page, side] of this.wanted) {
      if (this.failed.get(page) === side) continue;
      const resolution = this.resolutionFor(page);
      if (resolution >= side) {
        this.cancelSharpWork(page);
        continue;
      }
      if (side <= this.previewSide) continue;
      if (resolution < this.previewSide) continue;
      if (this.active.has(page)) continue;
      if (this.pendingSharp.has(page) || this.dueSharp.has(page)) continue;
      this.startSharpTimer(page, side);
    }
  }

  private startSharpTimer(page: number, side: number): void {
    const token = ++this.timerToken;
    const handle = setTimeout(() => {
      const pending = this.pendingSharp.get(page);
      if (pending === undefined || pending.token !== token) return;
      this.pendingSharp.delete(page);
      if (this.disposed) return;
      if (this.wanted.get(page) !== side) return;
      if (this.failed.get(page) === side) return;
      if (this.resolutionFor(page) >= side) {
        this.pump();
        return;
      }
      this.dueSharp.set(page, side);
      this.pump();
    }, this.sharpDelayMs);
    this.pendingSharp.set(page, { side, token, handle });
  }

  private nextRequest(): NextRequest | undefined {
    for (const [page, side] of this.wanted) {
      if (this.failed.get(page) === side) continue;
      if (this.active.has(page)) continue;
      const resolution = this.resolutionFor(page);
      if (resolution >= side) continue;
      if (side <= this.previewSide) continue;
      if (resolution >= this.previewSide) continue;
      return { page, kind: 'preview', side: this.previewSide };
    }
    for (const [page, side] of this.wanted) {
      if (this.failed.get(page) === side) continue;
      if (this.active.has(page)) continue;
      if (side > this.previewSide) continue;
      if (this.resolutionFor(page) >= side) continue;
      return { page, kind: 'sharp', side };
    }
    for (const [page, side] of this.wanted) {
      if (this.failed.get(page) === side) continue;
      if (this.active.has(page)) continue;
      const dueSide = this.dueSharp.get(page);
      if (dueSide === undefined || dueSide !== side) continue;
      this.dueSharp.delete(page);
      if (this.resolutionFor(page) >= side) continue;
      return { page, kind: 'sharp', side };
    }
    return undefined;
  }

  private startRequest(request: NextRequest): void {
    const controller = new AbortController();
    const active: ActiveRequest = {
      page: request.page,
      kind: request.kind,
      side: request.side,
      controller,
      cancelled: false,
    };
    this.active.set(request.page, active);
    let promise: Promise<RenderedPage>;
    try {
      promise = this.source.render(request.page, request.side, controller.signal);
    } catch (error) {
      this.failRequest(active, error instanceof Error ? error : new Error('Fallo al dibujar'));
      return;
    }
    promise.then(
      (rendered) => this.finishRequest(active, rendered),
      (error: unknown) => {
        this.failRequest(active, error instanceof Error ? error : new Error('Fallo al dibujar'));
      },
    );
  }

  private finishRequest(active: ActiveRequest, rendered: RenderedPage): void {
    if (active.cancelled || this.active.get(active.page) !== active) return;
    this.active.delete(active.page);
    if (this.wanted.get(active.page) !== undefined) {
      const cached = this.cache.peek(active.page);
      if (cached === undefined || rendered.side > cached.side) {
        this.cache.set(active.page, rendered);
      }
      if (active.kind === 'preview') {
        this.onPreview?.(active.page, rendered);
      } else {
        this.onRendered?.(active.page, rendered);
      }
    }
    this.pump();
  }

  private failRequest(active: ActiveRequest, error: Error): void {
    if (active.cancelled || this.active.get(active.page) !== active) return;
    this.active.delete(active.page);
    if (active.controller.signal.aborted) {
      this.pump();
      return;
    }
    const wantedSide = this.wanted.get(active.page);
    if (wantedSide !== undefined) {
      this.failed.set(active.page, wantedSide);
      this.cancelSharpWork(active.page);
    }
    this.onError?.(active.page, error);
    this.pump();
  }
}
