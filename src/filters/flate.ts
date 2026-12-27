import { constants, inflateSync } from 'node:zlib';
import { FilterLimitError, filterDamage } from './filter-error.ts';

const TOO_LARGE = 'ERR_BUFFER_TOO_LARGE';
const ZLIB_PREFIX = 'Z_';
const SYNC_FLUSH_MARKER = [0x00, 0x00, 0xff, 0xff];
const MAX_SALVAGED_BYTES = 32 * 1024 * 1024;

export function decodeFlate(data: Uint8Array, maxOutputBytes: number, salvage = true): Uint8Array {
  try {
    return inflateSync(data, { maxOutputLength: maxOutputBytes });
  } catch (cause) {
    const code = zlibCode(cause);
    if (code === TOO_LARGE) throw tooLarge(maxOutputBytes, cause);
    if (!code.startsWith(ZLIB_PREFIX)) throw cause;
    const flushed = inflateFlushed(data, maxOutputBytes);
    if (flushed !== undefined && endsAtSyncFlush(data)) return flushed;
    const salvageBytes = salvage ? Math.min(maxOutputBytes, MAX_SALVAGED_BYTES) : 0;
    const salvaged = flushed ?? salvagePrefix(data, salvageBytes);
    throw filterDamage('El stream Flate está truncado o dañado', salvaged, { cause });
  }
}

function inflateFlushed(data: Uint8Array, maxOutputBytes: number): Uint8Array | undefined {
  try {
    return inflateSync(data, {
      finishFlush: constants.Z_SYNC_FLUSH,
      maxOutputLength: maxOutputBytes,
    });
  } catch (cause) {
    const code = zlibCode(cause);
    if (code === TOO_LARGE) throw tooLarge(maxOutputBytes, cause);
    if (!code.startsWith(ZLIB_PREFIX)) throw cause;
    return undefined;
  }
}

function salvagePrefix(data: Uint8Array, maxOutputBytes: number): Uint8Array {
  let salvaged: Uint8Array = new Uint8Array(0);
  if (maxOutputBytes === 0) return salvaged;
  let readable = 0;
  let broken = data.length;
  while (broken - readable > 1) {
    const middle = (readable + broken) >>> 1;
    const output = inflatePrefix(data.subarray(0, middle), maxOutputBytes);
    if (output === undefined) {
      broken = middle;
    } else {
      readable = middle;
      salvaged = output;
    }
  }
  return salvaged;
}

function inflatePrefix(data: Uint8Array, maxOutputBytes: number): Uint8Array | undefined {
  try {
    return inflateFlushed(data, maxOutputBytes);
  } catch (cause) {
    if (cause instanceof FilterLimitError) return undefined;
    throw cause;
  }
}

function endsAtSyncFlush(data: Uint8Array): boolean {
  const start = data.length - SYNC_FLUSH_MARKER.length;
  return start >= 0 && SYNC_FLUSH_MARKER.every((byte, index) => data[start + index] === byte);
}

function tooLarge(maxOutputBytes: number, cause: unknown): FilterLimitError {
  return new FilterLimitError(`La salida de Flate supera el tope de ${maxOutputBytes} bytes`, {
    cause,
  });
}

function zlibCode(cause: unknown): string {
  if (!(cause instanceof Error) || !('code' in cause) || typeof cause.code !== 'string') {
    throw cause;
  }
  return cause.code;
}

export function flateEnd(data: Uint8Array, maxOutputBytes: number): number | undefined {
  try {
    const result: unknown = inflateSync(data, { info: true, maxOutputLength: maxOutputBytes });
    return consumedBytes(result);
  } catch (cause) {
    if (!(cause instanceof Error)) throw cause;
    return undefined;
  }
}

function consumedBytes(result: unknown): number | undefined {
  if (typeof result !== 'object' || result === null || !('engine' in result)) return undefined;
  const { engine } = result;
  if (typeof engine !== 'object' || engine === null || !('bytesWritten' in engine))
    return undefined;
  return typeof engine.bytesWritten === 'number' ? engine.bytesWritten : undefined;
}
