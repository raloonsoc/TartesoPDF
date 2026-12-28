import type { PageBox, PageGeometry, PageRotation } from './page-geometry.ts';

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
  readonly geometry: PageGeometry;
  readonly pixels: Uint8ClampedArray;
  readonly renderMs: number;
  readonly partial: boolean;
  readonly problemCount: number;
};

export type ViewerApiOptions = {
  readonly baseUrl?: string;
  readonly origin?: string;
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

function cropBoxHeader(response: Response, fallbackWidth: number, fallbackHeight: number): PageBox {
  const raw = response.headers.get('x-page-crop-box');
  if (raw !== null) {
    const parts = raw.trim().split(/\s+/).map(Number);
    const [left, bottom, right, top] = parts;
    if (
      parts.length === 4 &&
      left !== undefined &&
      bottom !== undefined &&
      right !== undefined &&
      top !== undefined &&
      [left, bottom, right, top].every((value) => Number.isFinite(value)) &&
      right > left &&
      top > bottom
    ) {
      return { left, bottom, right, top };
    }
  }
  return { left: 0, bottom: 0, right: fallbackWidth, top: fallbackHeight };
}

function rotationHeader(response: Response): PageRotation {
  const value = Number(response.headers.get('x-page-rotation'));
  if (value === 90 || value === 180 || value === 270) return value;
  return 0;
}

function userUnitHeader(response: Response): number {
  const value = Number(response.headers.get('x-page-user-unit'));
  return Number.isFinite(value) && value > 0 ? value : 1;
}

export class ViewerApi {
  private readonly baseUrl: string;
  private readonly origin: string | undefined;

  constructor(
    private readonly token: string,
    options: ViewerApiOptions = {},
  ) {
    this.baseUrl = options.baseUrl ?? '';
    this.origin = options.origin;
  }

  private path(path: string): string {
    return `${this.baseUrl}${path}`;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { 'X-Tarteso-Token': this.token, ...extra };
    if (this.origin !== undefined) headers.Origin = this.origin;
    return headers;
  }

  async request(path: string, signal: AbortSignal | undefined): Promise<Response> {
    const init: RequestInit = { headers: this.headers() };
    if (signal !== undefined) init.signal = signal;
    return fetch(this.path(path), init);
  }

  async uploadDocument(
    bytes: ArrayBuffer,
    name: string,
    signal: AbortSignal | undefined,
  ): Promise<DocumentSummary> {
    const init: RequestInit = {
      method: 'POST',
      headers: this.headers({
        'Content-Type': 'application/pdf',
        'X-Document-Name': encodeURIComponent(name),
      }),
      body: bytes,
    };
    if (signal !== undefined) init.signal = signal;
    const response = await fetch(this.path('/api/documents'), init);
    if (!response.ok) throw await errorFrom(response);
    return parseSummary(await response.json());
  }

  async recoverDocument(
    id: string,
    bytes: ArrayBuffer,
    name: string,
    signal: AbortSignal | undefined,
  ): Promise<DocumentSummary> {
    const init: RequestInit = {
      method: 'POST',
      headers: this.headers({
        'Content-Type': 'application/pdf',
        'X-Document-Name': encodeURIComponent(name),
      }),
      body: bytes,
    };
    if (signal !== undefined) init.signal = signal;
    const response = await fetch(
      this.path(`/api/documents/${encodeURIComponent(id)}/recover`),
      init,
    );
    if (!response.ok) throw await errorFrom(response);
    return parseSummary(await response.json());
  }

  async deleteDocument(id: string, signal?: AbortSignal): Promise<void> {
    const init: RequestInit = {
      method: 'DELETE',
      headers: this.headers(),
    };
    if (signal !== undefined) init.signal = signal;
    const response = await fetch(this.path(`/api/documents/${encodeURIComponent(id)}`), init);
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
    const widthPoints = numberHeader(response, 'x-page-width-points', width);
    const heightPoints = numberHeader(response, 'x-page-height-points', height);
    return {
      page,
      side,
      width,
      height,
      widthPoints,
      heightPoints,
      geometry: {
        cropBox: cropBoxHeader(response, widthPoints, heightPoints),
        rotation: rotationHeader(response),
        userUnit: userUnitHeader(response),
      },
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
