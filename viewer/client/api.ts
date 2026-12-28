export type DocumentSummary = {
  readonly id: string;
  readonly name: string;
  readonly pageCount: number;
  readonly size: number;
};

export type RenderedPage = {
  readonly page: number;
  readonly side: number;
  readonly width: number;
  readonly height: number;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly pixels: Uint8ClampedArray;
  readonly renderMs: number;
  readonly partial: boolean;
  readonly problemCount: number;
};

export class ViewerApiError extends Error {
  override readonly name = 'ViewerApiError';

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function readSessionToken(hash: string): string | undefined {
  const value = hash.startsWith('#') ? hash.slice(1) : hash;
  if (value.length === 0) return undefined;
  const token = new URLSearchParams(value).get('token');
  if (token === null || token.trim().length === 0) return undefined;
  return token;
}

async function errorFrom(response: Response): Promise<ViewerApiError> {
  let message = `El servidor respondió con ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (
      typeof body === 'object' &&
      body !== null &&
      'error' in body &&
      typeof body.error === 'string' &&
      body.error.length > 0
    ) {
      message = body.error;
    }
  } catch {
    return new ViewerApiError(message, response.status);
  }
  return new ViewerApiError(message, response.status);
}

function numberHeader(response: Response, name: string, fallback: number): number {
  const raw = response.headers.get(name);
  if (raw === null) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

export class ViewerApi {
  constructor(private readonly token: string) {}

  private get authHeaders(): Record<string, string> {
    return { 'X-Tarteso-Token': this.token };
  }

  async request(path: string, signal: AbortSignal | undefined): Promise<Response> {
    const init: RequestInit = { headers: this.authHeaders };
    if (signal !== undefined) init.signal = signal;
    return fetch(path, init);
  }

  async uploadDocument(
    bytes: ArrayBuffer,
    name: string,
    signal: AbortSignal | undefined,
  ): Promise<DocumentSummary> {
    const init: RequestInit = {
      method: 'POST',
      headers: {
        ...this.authHeaders,
        'Content-Type': 'application/pdf',
        'X-Document-Name': encodeURIComponent(name),
      },
      body: bytes,
    };
    if (signal !== undefined) init.signal = signal;
    const response = await fetch('/api/documents', init);
    if (!response.ok) throw await errorFrom(response);
    return parseSummary(await response.json());
  }

  async deleteDocument(id: string, signal?: AbortSignal): Promise<void> {
    const init: RequestInit = {
      method: 'DELETE',
      headers: this.authHeaders,
    };
    if (signal !== undefined) init.signal = signal;
    const response = await fetch(`/api/documents/${encodeURIComponent(id)}`, init);
    if (!response.ok && response.status !== 404) throw await errorFrom(response);
  }

  async readDocument(id: string, signal?: AbortSignal): Promise<DocumentSummary> {
    const response = await this.request(`/api/documents/${encodeURIComponent(id)}`, signal);
    if (!response.ok) throw await errorFrom(response);
    return parseSummary(await response.json());
  }

  async renderPage(
    id: string,
    page: number,
    side: number,
    signal?: AbortSignal,
  ): Promise<RenderedPage> {
    const response = await this.request(
      `/api/documents/${encodeURIComponent(id)}/pages/${page}?side=${side}`,
      signal,
    );
    if (!response.ok) throw await errorFrom(response);
    const width = numberHeader(response, 'x-page-width', 0);
    const height = numberHeader(response, 'x-page-height', 0);
    if (width <= 0 || height <= 0)
      throw new ViewerApiError('El servidor no devolvió la página', 500);
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength !== width * height * 4) {
      throw new ViewerApiError('La página recibida tiene un tamaño inesperado', 500);
    }
    return {
      page,
      side,
      width,
      height,
      widthPoints: numberHeader(response, 'x-page-width-points', width),
      heightPoints: numberHeader(response, 'x-page-height-points', height),
      pixels: new Uint8ClampedArray(buffer),
      renderMs: numberHeader(response, 'x-render-ms', 0),
      partial: response.headers.get('x-page-partial') === '1',
      problemCount: numberHeader(response, 'x-page-problems', 0),
    };
  }
}

function parseSummary(value: unknown): DocumentSummary {
  if (typeof value !== 'object' || value === null) {
    throw new ViewerApiError('Respuesta del servidor no válida', 500);
  }
  if (
    !('id' in value) ||
    typeof value.id !== 'string' ||
    !('name' in value) ||
    typeof value.name !== 'string' ||
    !('pageCount' in value) ||
    typeof value.pageCount !== 'number' ||
    !('size' in value) ||
    typeof value.size !== 'number'
  ) {
    throw new ViewerApiError('Respuesta del servidor no válida', 500);
  }
  return {
    id: value.id,
    name: value.name,
    pageCount: value.pageCount,
    size: value.size,
  };
}
