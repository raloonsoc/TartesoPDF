export const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
export const MAX_TOTAL_DOCUMENT_BYTES = 256 * 1024 * 1024;
export const MAX_DOCUMENTS = 8;
export const MAX_VIEWER_PAGES = 10_000;
export const MIN_RENDER_SIDE = 32;
export const MAX_RENDER_SIDE = 3000;
export const DEFAULT_RENDER_SIDE = 1600;
export const OPEN_TIME_LIMIT_MS = 10_000;
export const PAGE_TIME_LIMIT_MS = 15_000;
export const QUEUE_TIME_LIMIT_MS = 15_000;
export const WORKER_RESPONSE_GRACE_MS = 2_000;
export const SESSION_IDLE_MS = 60_000;
export const MAX_DOCUMENT_NAME_LENGTH = 255;
export const TOKEN_BYTES = 32;
export const DOCUMENT_ID_BYTES = 16;

export function serverIdleTimeoutSeconds(
  queueTimeLimitMs: number,
  openTimeLimitMs: number,
  pageTimeLimitMs: number,
): number {
  const maxRequestMilliseconds =
    queueTimeLimitMs + openTimeLimitMs + pageTimeLimitMs + WORKER_RESPONSE_GRACE_MS;
  return Math.max(15, Math.ceil(maxRequestMilliseconds / 1000) + 5);
}
