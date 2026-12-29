export type ThumbnailQueueOptions = {
  readonly isReadingIdle: () => boolean;
  readonly whenReadingIdle: () => Promise<void>;
  readonly draw: (page: number, signal: AbortSignal) => Promise<void>;
  readonly onFailure: (page: number, error: unknown) => void;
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
    for (const page of this.failed) {
      if (!pages.includes(page)) this.failed.delete(page);
    }
    if (this.active !== undefined && !pages.includes(this.active.page)) {
      this.active.controller.abort();
    }
    const drawing = this.active?.controller.signal.aborted === false ? this.active.page : undefined;
    this.wanted = pages.filter((page) => !this.failed.has(page) && page !== drawing);
    if (!this.running) void this.run();
  }

  dispose(): void {
    this.wanted = [];
    this.active?.controller.abort();
  }

  private async run(): Promise<void> {
    this.running = true;
    while (this.wanted.length > 0) {
      while (!this.options.isReadingIdle()) await this.options.whenReadingIdle();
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
    } catch (error) {
      if (controller.signal.aborted) return;
      this.failed.add(page);
      this.options.onFailure(page, error);
    } finally {
      this.active = undefined;
    }
  }
}
