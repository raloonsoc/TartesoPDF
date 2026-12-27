import { inflateSync } from 'node:zlib';
import { FilterError, FilterLimitError, filterDamage } from './filter-error.ts';
import { inflatePartial } from './inflate-partial.ts';

const TOO_LARGE = 'ERR_BUFFER_TOO_LARGE';
const ZLIB_PREFIX = 'Z_';

export function decodeFlate(
  data: Uint8Array,
  maxOutputBytes: number,
  salvage = true,
  work?: (units: number) => void,
): Uint8Array {
  try {
    return inflateSync(data, { maxOutputLength: maxOutputBytes });
  } catch (cause) {
    const code = zlibCode(cause);
    if (code === TOO_LARGE) throw tooLarge(maxOutputBytes, cause);
    if (!code.startsWith(ZLIB_PREFIX)) throw cause;
    const message = 'El stream Flate está truncado o dañado';
    const partial = inflatePartial(data, maxOutputBytes, work);
    if (partial.flushed) return partial.output;
    if (!salvage) {
      throw new FilterError(message, { cause, decodedBytes: partial.output.length });
    }
    throw filterDamage(message, partial.output, { cause });
  }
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
