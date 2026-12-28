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

export class DocumentStore {
  private readonly documents = new Map<string, StoredViewerDocument>();
  private uploadsInProgress = 0;
  private reservedBytes = 0;
  private committedBytes = 0;

  constructor(
    private readonly maxDocuments: number,
    private readonly maxTotalBytes: number,
  ) {}

  get(id: string): StoredViewerDocument | undefined {
    return this.documents.get(id);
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
        this.committedBytes += document.size;
        this.documents.set(document.id, document);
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
    const document = this.documents.get(id);
    if (document === undefined) return undefined;
    this.documents.delete(id);
    this.committedBytes -= document.size;
    return document;
  }
}
