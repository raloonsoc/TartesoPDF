import type { Rectangle, Rotation } from '../src/cos/page-attributes.ts';
import type { OpenedDocument } from '../src/render/open-document.ts';

export type EngineLimits = {
  readonly maxOpenMilliseconds: number;
  readonly pageMilliseconds: number;
  readonly maxWorkers?: number;
};

export type WorkerOpenResult = {
  readonly pageCount: number;
};

export type WorkerRenderResult = {
  readonly width: number;
  readonly height: number;
  readonly widthPoints: number;
  readonly heightPoints: number;
  readonly cropBox: Rectangle;
  readonly rotation: Rotation;
  readonly userUnit: number;
  readonly pixels: Uint8ClampedArray;
  readonly renderMs: number;
  readonly partial: boolean;
  readonly problemCount: number;
};

export type WorkerTextGlyph = {
  readonly text: string | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
};

export const MAX_TEXT_GLYPHS = 100_000;
export const MAX_TEXT_CHUNK_BYTES = 256 * 1024;

export type WorkerTextChunk = {
  readonly body: string;
};

export type WorkerErrorData = {
  readonly name: string;
  readonly message: string;
};

export type WorkerRequest = {
  readonly id: number;
  readonly op: string;
  readonly docId: string;
  readonly payload?: unknown;
  readonly bytes?: Uint8Array;
  readonly limits?: EngineLimits;
};

export type WorkerResponse =
  | { readonly id: number; readonly ok: true; readonly result: unknown }
  | { readonly id: number; readonly ok: false; readonly error: WorkerErrorData };

export type WorkerOperation = {
  readonly name: string;
  run(document: OpenedDocument, payload: unknown): unknown;
};

export function isWorkerResponse(value: unknown): value is WorkerResponse {
  if (typeof value !== 'object' || value === null) return false;
  if (!('id' in value) || typeof value.id !== 'number') return false;
  if (!('ok' in value) || typeof value.ok !== 'boolean') return false;
  if (value.ok) return 'result' in value;
  if (!('error' in value) || typeof value.error !== 'object' || value.error === null) {
    return false;
  }
  return (
    'name' in value.error &&
    typeof value.error.name === 'string' &&
    'message' in value.error &&
    typeof value.error.message === 'string'
  );
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isRectangle(value: unknown): value is Rectangle {
  if (typeof value !== 'object' || value === null) return false;
  return (
    'left' in value &&
    isNumber(value.left) &&
    'bottom' in value &&
    isNumber(value.bottom) &&
    'right' in value &&
    isNumber(value.right) &&
    'top' in value &&
    isNumber(value.top)
  );
}

function isRotation(value: unknown): value is Rotation {
  return value === 0 || value === 90 || value === 180 || value === 270;
}

export function isWorkerTextChunk(value: unknown): value is WorkerTextChunk {
  return (
    typeof value === 'object' && value !== null && 'body' in value && typeof value.body === 'string'
  );
}

export function isWorkerRenderResult(value: unknown): value is WorkerRenderResult {
  if (typeof value !== 'object' || value === null) return false;
  if (
    !('width' in value) ||
    !isNumber(value.width) ||
    !('height' in value) ||
    !isNumber(value.height) ||
    !('widthPoints' in value) ||
    !isNumber(value.widthPoints) ||
    !('heightPoints' in value) ||
    !isNumber(value.heightPoints) ||
    !('cropBox' in value) ||
    !isRectangle(value.cropBox) ||
    !('rotation' in value) ||
    !isRotation(value.rotation) ||
    !('userUnit' in value) ||
    !isNumber(value.userUnit) ||
    !('pixels' in value) ||
    !(value.pixels instanceof Uint8ClampedArray) ||
    !('renderMs' in value) ||
    !isNumber(value.renderMs) ||
    !('partial' in value) ||
    typeof value.partial !== 'boolean' ||
    !('problemCount' in value) ||
    !isNumber(value.problemCount)
  ) {
    return false;
  }
  return (
    value.width > 0 &&
    value.height > 0 &&
    value.userUnit > 0 &&
    value.pixels.byteLength === value.width * value.height * 4
  );
}
