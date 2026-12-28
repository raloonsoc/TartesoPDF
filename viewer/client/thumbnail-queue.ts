export type ThumbnailQueueOptions = {
  readonly whenReadingIdle: () => Promise<void>;
  readonly draw: (page: number, signal: AbortSignal) => Promise<void>;
};

type ActiveThumbnail = {
  readonly page: number;
  readonly controller: AbortController;
};

export class ThumbnailQueue {
  private wanted: readonly number[] = [];
  private readonly failed = new Set<number>();
  private active: ActiveThumbnail | undefined;
  private running = false;

  constructor(private readonly options: ThumbnailQueueOptions) {}

  want(pages: readonly number[]): void {
    this.wanted = pages.filter((page) => !this.failed.has(page) && page !== this.active?.page);
    if (this.active !== undefined && !pages.includes(this.active.page)) {
      this.active.controller.abort();
    }
    if (!this.running) void this.run();
  }

  dispose(): void {
    this.wanted = [];
    this.active?.controller.abort();
  }

  private async run(): Promise<void> {
    this.running = true;
    while (this.wanted.length > 0) {
      await this.options.whenReadingIdle();
      const page = this.wanted[0];
      if (page === undefined) break;
      this.wanted = this.wanted.slice(1);
      await this.draw(page);
    }
    this.running = false;
  }

  private async draw(page: number): Promise<void> {
    const controller = new AbortController();
    this.active = { page, controller };
    try {
      await this.options.draw(page, controller.signal);
    } catch {
      if (!controller.signal.aborted) this.failed.add(page);
    } finally {
      this.active = undefined;
    }
  }
}
