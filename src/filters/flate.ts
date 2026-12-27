import { inflateSync } from 'node:zlib';
import { FilterError, FilterLimitError } from './filter-error.ts';

export function decodeFlate(data: Uint8Array, maxOutputBytes: number): Uint8Array {
  try {
    return inflateSync(data, { maxOutputLength: maxOutputBytes });
  } catch (cause) {
    if (!(cause instanceof Error) || !('code' in cause) || typeof cause.code !== 'string') {
      throw cause;
    }
    if (cause.code === 'ERR_BUFFER_TOO_LARGE') {
      throw new FilterLimitError(`La salida de Flate supera el tope de ${maxOutputBytes} bytes`, {
        cause,
      });
    }
    if (cause.code.startsWith('Z_')) {
      throw new FilterError('El stream Flate está truncado o dañado', { cause });
    }
    throw cause;
  }
}
