import { type CffDict, parseDict, parseIndex, readU16, requireOffset } from './cff-index.ts';
import { readMatrixScale } from './cff-matrix.ts';
import type { CffFontDict, PrivateReader } from './cff-private.ts';
import { FontError } from './font-error.ts';

const TOP_FDARRAY = 1236;
const MAX_FONT_DICTS = 256;
const FD_SELECT_FORMAT_0 = 0;
const FD_SELECT_FORMAT_3 = 3;

function checkedFontDict(fd: number, fontDictCount: number, damage: string[]): number {
  if (fd < fontDictCount) return fd;
  damage.push(`El FDSelect CFF apunta a un Font DICT fuera de rango: ${fd}`);
  return fontDictCount;
}

export function readFdSelect(
  bytes: Uint8Array,
  offset: number,
  glyphCount: number,
  fontDictCount: number,
  damage: string[],
): Uint16Array {
  if (!Number.isInteger(offset) || offset < 0 || offset >= bytes.length) {
    throw new FontError('El FDSelect CFF apunta fuera del fichero');
  }
  const format = bytes[offset] ?? 0;
  const select = new Uint16Array(glyphCount);
  if (format === FD_SELECT_FORMAT_0) {
    if (offset + 1 + glyphCount > bytes.length) {
      throw new FontError('El FDSelect CFF formato 0 está truncado');
    }
    for (let glyph = 0; glyph < glyphCount; glyph++) {
      const fd = bytes[offset + 1 + glyph] ?? 0;
      select[glyph] = checkedFontDict(fd, fontDictCount, damage);
    }
    return select;
  }
  if (format !== FD_SELECT_FORMAT_3) {
    throw new FontError(`Formato FDSelect CFF desconocido: ${format}`);
  }
  if (offset + 3 > bytes.length) throw new FontError('El FDSelect CFF formato 3 está truncado');
  const rangeCount = readU16(bytes, offset + 1);
  if (rangeCount === 0) throw new FontError('El FDSelect CFF formato 3 no tiene rangos');
  const rangesStart = offset + 3;
  const sentinelOffset = rangesStart + rangeCount * 3;
  if (sentinelOffset + 2 > bytes.length) {
    throw new FontError('El FDSelect CFF formato 3 está truncado');
  }
  let nextFirst = 0;
  let currentFd = 0;
  for (let index = 0; index < rangeCount; index++) {
    const rangeOffset = rangesStart + index * 3;
    const first = readU16(bytes, rangeOffset);
    const fd = checkedFontDict(bytes[rangeOffset + 2] ?? 0, fontDictCount, damage);
    if (index === 0 && first !== 0) {
      throw new FontError('El FDSelect CFF formato 3 no empieza en el glifo 0');
    }
    if (first < nextFirst || first >= glyphCount) {
      throw new FontError('El FDSelect CFF formato 3 tiene rangos desordenados o fuera de rango');
    }
    if (index > 0) {
      for (let glyph = nextFirst; glyph < first; glyph++) select[glyph] = currentFd;
    }
    currentFd = fd;
    nextFirst = first;
  }
  const sentinel = readU16(bytes, sentinelOffset);
  if (sentinel !== glyphCount) {
    throw new FontError('El FDSelect CFF formato 3 tiene un centinela inválido');
  }
  for (let glyph = nextFirst; glyph < glyphCount; glyph++) select[glyph] = currentFd;
  return select;
}

export function readCidFontDicts(
  bytes: Uint8Array,
  top: CffDict,
  damage: string[],
  readPrivate: PrivateReader,
): CffFontDict[] {
  const fdArrayOffset = requireOffset(top, TOP_FDARRAY, 'Font DICT INDEX');
  const fdArray = parseIndex(bytes, fdArrayOffset, damage).entries;
  if (fdArray.length === 0 || fdArray.length > MAX_FONT_DICTS) {
    throw new FontError(`La fuente CFF CID-keyed tiene un FDArray inválido: ${fdArray.length}`);
  }
  return fdArray.map((entry) => {
    const fontDict = parseDict(entry, damage);
    return { ...readPrivate(fontDict), matrixScale: readMatrixScale(fontDict) };
  });
}
