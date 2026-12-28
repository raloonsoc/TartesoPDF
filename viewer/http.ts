import { timingSafeEqual } from 'node:crypto';
import { MAX_DOCUMENT_NAME_LENGTH } from './limits.ts';

export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

export type BodyRead =
  | { readonly kind: 'ok'; readonly bytes: Uint8Array }
  | { readonly kind: 'too-large' }
  | { readonly kind: 'invalid-length' };

export function withHeaders(
  body: string | Uint8Array | ArrayBuffer | null,
  status: number,
  headers: Readonly<Record<string, string>>,
): Response {
  const merged = new Headers(SECURITY_HEADERS);
  for (const [name, value] of Object.entries(headers)) merged.set(name, value);
  return new Response(body, { status, headers: merged });
}

export function json(status: number, value: unknown): Response {
  return withHeaders(JSON.stringify(value), status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

export function text(status: number, value: string): Response {
  return withHeaders(value, status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

export function finalize(response: Response, noStore: boolean): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
  if (noStore) headers.set('Cache-Control', 'no-store');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function tokenMatches(expected: string, provided: string | null): boolean {
  if (provided === null) return false;
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  if (expectedBytes.length !== providedBytes.length) return false;
  return timingSafeEqual(expectedBytes, providedBytes);
}

function stripControls(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) continue;
    result += value[index] ?? '';
  }
  return result;
}

export function documentName(request: Request): string {
  const raw = request.headers.get('x-document-name');
  if (raw === null) return 'documento.pdf';
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    decoded = raw;
  }
  const base = decoded.split(/[\\/]/).pop() ?? '';
  const cleaned = stripControls(base).trim();
  if (cleaned.length === 0) return 'documento.pdf';
  return cleaned.slice(0, MAX_DOCUMENT_NAME_LENGTH);
}

export async function readLimitedBody(request: Request, limit: number): Promise<BodyRead> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isSafeInteger(length) || length < 0) return { kind: 'invalid-length' };
    if (length > limit) return { kind: 'too-large' };
  }
  const body = request.body;
  if (body === null) return { kind: 'ok', bytes: new Uint8Array(0) };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return { kind: 'too-large' };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { kind: 'ok', bytes };
}

export function parseSide(
  value: string | null,
  min: number,
  max: number,
  defaultValue: number,
): number | undefined {
  if (value === null) return Math.min(Math.max(defaultValue, min), max);
  if (!/^\d+$/.test(value)) return undefined;
  const side = Number(value);
  if (!Number.isSafeInteger(side)) return undefined;
  return Math.min(Math.max(side, min), max);
}

export function parsePageIndex(value: string, pageCount: number): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const index = Number(value);
  if (!Number.isSafeInteger(index) || index < 0 || index >= pageCount) return undefined;
  return index;
}

export function contentTypeAllowed(request: Request): boolean {
  const header = request.headers.get('content-type');
  if (header === null) return false;
  const type = (header.split(';')[0] ?? '').trim().toLowerCase();
  return type === 'application/pdf' || type === 'application/octet-stream';
}
