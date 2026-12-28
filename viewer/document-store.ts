export type StoredViewerDocument = {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly pageCount: number;
};

export class DocumentQuotaError extends Error {
  override readonly name = 'DocumentQuotaError';
}

export type UploadReservation = {
  readonly bytes: number;
  commit(document: StoredViewerDocument): void;
  release(): void;
};

type StoredEntry = {
  readonly document: StoredViewerDocument;
  timer: ReturnType<typeof setTimeout> | undefined;
  active: number;
};

export class DocumentStore {
  private readonly documents = new Map<string, StoredEntry>();
  private uploadsInProgress = 0;
  private reservedBytes = 0;
  private committedBytes = 0;

  constructor(
    private readonly maxDocuments: number,
    private readonly maxTotalBytes: number,
    private readonly idleMilliseconds: number,
    private readonly onExpire: (document: StoredViewerDocument) => void,
  ) {}

  get(id: string): StoredViewerDocument | undefined {
    const entry = this.documents.get(id);
    if (entry === undefined) return undefined;
    this.armExpiry(id, entry);
    return entry.document;
  }

  acquire(id: string): StoredViewerDocument | undefined {
    const entry = this.documents.get(id);
    if (entry === undefined) return undefined;
    this.clearTimer(entry);
    entry.active += 1;
    return entry.document;
  }

  release(id: string): void {
    const entry = this.documents.get(id);
    if (entry === undefined) return;
    if (entry.active <= 0) return;
    entry.active -= 1;
    if (entry.active === 0) this.armExpiry(id, entry);
  }

  reserveUpload(bytes: number): UploadReservation {
    if (this.documents.size + this.uploadsInProgress >= this.maxDocuments) {
      throw new DocumentQuotaError('Demasiados documentos abiertos');
    }
    const reservation = Math.max(0, bytes);
    if (this.committedBytes + this.reservedBytes + reservation > this.maxTotalBytes) {
      throw new DocumentQuotaError('Demasiados datos abiertos a la vez');
    }
    this.uploadsInProgress += 1;
    this.reservedBytes += reservation;
    let active = true;
    return {
      bytes: reservation,
      commit: (document: StoredViewerDocument): void => {
        if (!active) return;
        active = false;
        this.uploadsInProgress -= 1;
        this.reservedBytes -= reservation;
        const previous = this.documents.get(document.id);
        if (previous !== undefined) {
          this.clearTimer(previous);
          this.committedBytes -= previous.document.size;
        }
        this.committedBytes += document.size;
        const entry: StoredEntry = { document, timer: undefined, active: 0 };
        this.documents.set(document.id, entry);
        this.armExpiry(document.id, entry);
      },
      release: (): void => {
        if (!active) return;
        active = false;
        this.uploadsInProgress -= 1;
        this.reservedBytes -= reservation;
      },
    };
  }

  delete(id: string): StoredViewerDocument | undefined {
    const entry = this.documents.get(id);
    if (entry === undefined) return undefined;
    this.documents.delete(id);
    this.clearTimer(entry);
    this.committedBytes -= entry.document.size;
    return entry.document;
  }

  dispose(): void {
    for (const entry of this.documents.values()) this.clearTimer(entry);
    this.documents.clear();
    this.committedBytes = 0;
    this.reservedBytes = 0;
    this.uploadsInProgress = 0;
  }

  private armExpiry(id: string, entry: StoredEntry): void {
    this.clearTimer(entry);
    if (entry.active > 0) return;
    entry.timer = setTimeout(() => {
      entry.timer = undefined;
      if (entry.active > 0 || this.documents.get(id) !== entry) return;
      this.documents.delete(id);
      this.committedBytes -= entry.document.size;
      this.onExpire(entry.document);
    }, this.idleMilliseconds);
  }

  private clearTimer(entry: StoredEntry): void {
    if (entry.timer !== undefined) {
      clearTimeout(entry.timer);
      entry.timer = undefined;
    }
  }
}
