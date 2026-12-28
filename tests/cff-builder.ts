import { CFF_STANDARD_STRINGS_DATA } from '../src/fonts/cff-standard-strings.ts';

export type CffGlyphSpec = {
  readonly name: string;
  readonly charstring: Uint8Array;
};

export type CffEncodingSpec =
  | { readonly kind: 'standard' }
  | { readonly kind: 'expert' }
  | { readonly kind: 'format0'; readonly codes: readonly number[] }
  | { readonly kind: 'format1'; readonly ranges: readonly (readonly [number, number])[] };

export type BuildCffOptions = {
  readonly glyphs: readonly CffGlyphSpec[];
  readonly localSubrs?: readonly Uint8Array[];
  readonly globalSubrs?: readonly Uint8Array[];
  readonly encoding?: CffEncodingSpec;
  readonly defaultWidthX?: number;
  readonly nominalWidthX?: number;
  readonly charsetFormat?: 0 | 1 | 2;
  readonly matrix?: readonly number[];
};

const STANDARD_STRINGS = CFF_STANDARD_STRINGS_DATA.trim().split(/\s+/);
const STANDARD_SID = new Map<string, number>();
for (let index = 0; index < STANDARD_STRINGS.length; index++) {
  const name = STANDARD_STRINGS[index];
  if (name !== undefined && !STANDARD_SID.has(name)) STANDARD_SID.set(name, index);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let length = 0;
  for (const part of parts) length += part.length;
  const output = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function u16(value: number): Uint8Array {
  return Uint8Array.of((value >>> 8) & 0xff, value & 0xff);
}

export function cffNumber(value: number): number[] {
  if (Number.isInteger(value)) {
    if (value >= -107 && value <= 107) return [value + 139];
    if (value >= 108 && value <= 1131) {
      const adjusted = value - 108;
      return [247 + (adjusted >> 8), adjusted & 0xff];
    }
    if (value <= -108 && value >= -1131) {
      const adjusted = -value - 108;
      return [251 + (adjusted >> 8), adjusted & 0xff];
    }
    return [28, (value >> 8) & 0xff, value & 0xff];
  }
  const fixed = Math.round(value * 65536);
  return [255, (fixed >>> 24) & 0xff, (fixed >>> 16) & 0xff, (fixed >>> 8) & 0xff, fixed & 0xff];
}

export function cffOp(operator: number, escaped = false): number[] {
  return escaped ? [12, operator] : [operator];
}

export function cffProgram(
  parts: readonly (number | readonly number[] | Uint8Array)[],
): Uint8Array {
  const flat: number[] = [];
  for (const part of parts) {
    if (typeof part === 'number') {
      for (const byte of cffNumber(part)) flat.push(byte);
    } else {
      for (const value of part) flat.push(value);
    }
  }
  return Uint8Array.from(flat);
}

function encodeIndex(entries: readonly Uint8Array[]): Uint8Array {
  if (entries.length === 0) return u16(0);
  let dataLength = 0;
  for (const entry of entries) dataLength += entry.length;
  const offSize = dataLength + 1 <= 0xff ? 1 : dataLength + 1 <= 0xffff ? 2 : 3;
  const header = u16(entries.length);
  const count = entries.length;
  let offset = 1;
  const offsets = new Uint8Array((count + 1) * offSize);
  const writeOffset = (index: number, value: number): void => {
    for (let byte = 0; byte < offSize; byte++) {
      const shift = (offSize - 1 - byte) * 8;
      offsets[index * offSize + byte] = (value >>> shift) & 0xff;
    }
  };
  writeOffset(0, offset);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry === undefined) throw new Error('Entrada CFF ausente');
    offset += entry.length;
    writeOffset(index + 1, offset);
  }
  return concat([header, Uint8Array.of(offSize), offsets, ...entries]);
}

function longInt(value: number): Uint8Array {
  return Uint8Array.of(
    29,
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  );
}

function realNumber(value: number): number[] {
  const nibbles = [...String(value)].map((digit) => {
    if (digit === '.') return 0xa;
    if (digit === '-') return 0xe;
    return Number(digit);
  });
  nibbles.push(0xf);
  if (nibbles.length % 2 === 1) nibbles.push(0xf);
  const bytes = [30];
  for (let index = 0; index < nibbles.length; index += 2) {
    bytes.push(((nibbles[index] ?? 0) << 4) | (nibbles[index + 1] ?? 0));
  }
  return bytes;
}

function fontMatrix(matrix: number | readonly number[] | undefined): number[] {
  if (matrix === undefined) return [];
  const terms = typeof matrix === 'number' ? [matrix, 0, 0, matrix, 0, 0] : matrix;
  return terms.flatMap(realNumber).concat(12, 7);
}

function encodeDict(entries: readonly (readonly [number, readonly number[]])[]): Uint8Array {
  const parts: number[] = [];
  for (const [operator, operands] of entries) {
    for (const operand of operands) {
      const encoded = longInt(operand);
      parts.push(...encoded);
    }
    if (operator >= 1200) {
      parts.push(12, operator - 1200);
    } else {
      parts.push(operator);
    }
  }
  return Uint8Array.from(parts);
}

function encodeCharset(sids: readonly number[], format: 0 | 1 | 2): Uint8Array {
  if (format === 0) {
    const parts: Uint8Array[] = [Uint8Array.of(0)];
    for (let glyph = 1; glyph < sids.length; glyph++) parts.push(u16(sids[glyph] ?? 0));
    return concat(parts);
  }
  const parts: Uint8Array[] = [Uint8Array.of(format)];
  let glyph = 1;
  while (glyph < sids.length) {
    const first = sids[glyph] ?? 0;
    let left = 0;
    while (glyph + left + 1 < sids.length && (sids[glyph + left + 1] ?? 0) === first + left + 1) {
      left++;
    }
    if (format === 1 && left > 255) left = 255;
    parts.push(u16(first));
    if (format === 1) parts.push(Uint8Array.of(left));
    else parts.push(u16(left));
    glyph += left + 1;
  }
  return concat(parts);
}

function encodeEncoding(spec: CffEncodingSpec): Uint8Array | undefined {
  if (spec.kind === 'standard' || spec.kind === 'expert') return undefined;
  if (spec.kind === 'format0') {
    const parts: number[] = [0, spec.codes.length];
    for (const code of spec.codes) parts.push(code & 0xff);
    return Uint8Array.from(parts);
  }
  const parts: number[] = [1, spec.ranges.length];
  for (const [first, left] of spec.ranges) parts.push(first & 0xff, left & 0xff);
  return Uint8Array.from(parts);
}

export type WrapOttoOptions = {
  readonly declaredLength?: number;
  readonly data?: Uint8Array;
  readonly tag?: string;
};

const SFNT_HEADER_SIZE = 12;
const SFNT_RECORD_SIZE = 16;
const SFNT_OTTO = [0x4f, 0x54, 0x54, 0x4f] as const;

export function wrapOtto(cffBytes: Uint8Array, options: WrapOttoOptions = {}): Uint8Array {
  const data = options.data ?? cffBytes;
  const tableOffset = SFNT_HEADER_SIZE + SFNT_RECORD_SIZE;
  const declaredLength = options.declaredLength ?? cffBytes.length;
  const tag = options.tag ?? 'CFF ';
  const output = new Uint8Array(tableOffset + data.length);
  output.set(SFNT_OTTO, 0);
  output[4] = 0;
  output[5] = 1;
  output[12] = tag.charCodeAt(0) & 0xff;
  output[13] = tag.charCodeAt(1) & 0xff;
  output[14] = tag.charCodeAt(2) & 0xff;
  output[15] = tag.charCodeAt(3) & 0xff;
  output[20] = (tableOffset >>> 24) & 0xff;
  output[21] = (tableOffset >>> 16) & 0xff;
  output[22] = (tableOffset >>> 8) & 0xff;
  output[23] = tableOffset & 0xff;
  output[24] = (declaredLength >>> 24) & 0xff;
  output[25] = (declaredLength >>> 16) & 0xff;
  output[26] = (declaredLength >>> 8) & 0xff;
  output[27] = declaredLength & 0xff;
  output.set(data, tableOffset);
  return output;
}

export type CidCffFontDictSpec = {
  readonly localSubrs?: readonly Uint8Array[];
  readonly defaultWidthX?: number;
  readonly nominalWidthX?: number;
  readonly matrixScale?: number | readonly number[];
};

export type BuildCidCffOptions = {
  readonly topMatrixScale?: number | readonly number[];
  readonly glyphs: readonly Uint8Array[];
  readonly cids: readonly number[];
  readonly fdSelect: readonly number[];
  readonly fontDicts: readonly CidCffFontDictSpec[];
  readonly registry?: string;
  readonly ordering?: string;
  readonly supplement?: number;
  readonly globalSubrs?: readonly Uint8Array[];
  readonly charsetFormat?: 0 | 1 | 2;
  readonly fdSelectFormat?: 0 | 3;
  readonly name?: string;
};

function encodeFdSelect(
  fdSelect: readonly number[],
  format: 0 | 3,
  glyphCount: number,
): Uint8Array {
  if (format === 0) {
    const bytes = new Uint8Array(1 + glyphCount);
    bytes[0] = 0;
    for (let glyph = 0; glyph < glyphCount; glyph++) {
      bytes[1 + glyph] = fdSelect[glyph] ?? 0;
    }
    return bytes;
  }
  const ranges: { readonly first: number; readonly fd: number }[] = [];
  let previous = -1;
  for (let glyph = 0; glyph < glyphCount; glyph++) {
    const fd = fdSelect[glyph] ?? 0;
    if (fd !== previous) {
      ranges.push({ first: glyph, fd });
      previous = fd;
    }
  }
  const bytes = new Uint8Array(1 + 2 + ranges.length * 3 + 2);
  bytes[0] = 3;
  const writeU16 = (offset: number, value: number): void => {
    bytes[offset] = (value >>> 8) & 0xff;
    bytes[offset + 1] = value & 0xff;
  };
  writeU16(1, ranges.length);
  let cursor = 3;
  for (const range of ranges) {
    writeU16(cursor, range.first);
    bytes[cursor + 2] = range.fd;
    cursor += 3;
  }
  writeU16(cursor, glyphCount);
  return bytes;
}

export function buildCidCff(options: BuildCidCffOptions): Uint8Array {
  const glyphCount = options.glyphs.length;
  if (glyphCount === 0) throw new Error('La fuente CFF CID necesita glifos');
  if (options.cids.length !== glyphCount || options.fdSelect.length !== glyphCount) {
    throw new Error('Las tablas CID y FDSelect deben cubrir todos los glifos');
  }
  if (options.fontDicts.length === 0 || options.fontDicts.length > 256) {
    throw new Error('El FDArray de prueba necesita entre 1 y 256 diccionarios');
  }
  for (const fd of options.fdSelect) {
    if (!Number.isInteger(fd) || fd < 0 || fd >= options.fontDicts.length) {
      throw new Error(`Índice FDSelect fuera de rango: ${fd}`);
    }
  }
  const registry = options.registry ?? 'Adobe';
  const ordering = options.ordering ?? 'Identity';
  const supplement = options.supplement ?? 0;
  const encoder = new TextEncoder();
  const nameIndex = encodeIndex([encoder.encode(options.name ?? 'TestCidFont')]);
  const stringIndex = encodeIndex([encoder.encode(registry), encoder.encode(ordering)]);
  const registrySid = STANDARD_STRINGS.length;
  const orderingSid = STANDARD_STRINGS.length + 1;
  const globalSubrs = encodeIndex(options.globalSubrs ?? []);
  const charStrings = encodeIndex(options.glyphs);
  const charset = encodeCharset(options.cids, options.charsetFormat ?? 0);
  const fdSelect = encodeFdSelect(options.fdSelect, options.fdSelectFormat ?? 0, glyphCount);

  const topMatrix = Uint8Array.from(fontMatrix(options.topMatrixScale));
  const topPlaceholder = encodeIndex([
    concat([
      encodeDict([
        [1230, [0, 0, 0]],
        [17, [0]],
        [15, [0]],
        [1236, [0]],
        [1237, [0]],
      ]),
      topMatrix,
    ]),
  ]);
  const charStringsOffset =
    4 + nameIndex.length + topPlaceholder.length + stringIndex.length + globalSubrs.length;
  const charsetOffset = charStringsOffset + charStrings.length;
  const fdSelectOffset = charsetOffset + charset.length;
  const fdArrayOffset = fdSelectOffset + fdSelect.length;
  const fontDictPlaceholders = options.fontDicts.map((fontDict) =>
    concat([encodeDict([[18, [0, 0]]]), Uint8Array.from(fontMatrix(fontDict.matrixScale))]),
  );
  const fdArrayPlaceholder = encodeIndex(fontDictPlaceholders);
  let privateCursor = fdArrayOffset + fdArrayPlaceholder.length;
  const privateBlocks: Uint8Array[] = [];
  const fontDictEntries: Uint8Array[] = [];
  for (const fontDict of options.fontDicts) {
    const defaultWidthX = fontDict.defaultWidthX ?? 0;
    const nominalWidthX = fontDict.nominalWidthX ?? 0;
    const localSubrs = encodeIndex(fontDict.localSubrs ?? []);
    const privateTemplate = encodeDict([
      [20, [defaultWidthX]],
      [21, [nominalWidthX]],
      [19, [0]],
    ]);
    const privateDict = encodeDict([
      [20, [defaultWidthX]],
      [21, [nominalWidthX]],
      [19, [privateTemplate.length]],
    ]);
    if (privateDict.length !== privateTemplate.length) {
      throw new Error('El Private DICT CFF de prueba cambió de tamaño');
    }
    const privateSize = privateDict.length + localSubrs.length;
    fontDictEntries.push(
      concat([
        encodeDict([[18, [privateSize, privateCursor]]]),
        Uint8Array.from(fontMatrix(fontDict.matrixScale)),
      ]),
    );
    privateBlocks.push(concat([privateDict, localSubrs]));
    privateCursor += privateSize;
  }
  const fontDictIndex = encodeIndex(fontDictEntries);
  if (fontDictIndex.length !== fdArrayPlaceholder.length) {
    throw new Error('El Font DICT INDEX CFF de prueba cambió de tamaño');
  }
  const topDict = encodeDict([
    [1230, [registrySid, orderingSid, supplement]],
    [17, [charStringsOffset]],
    [15, [charsetOffset]],
    [1236, [fdArrayOffset]],
    [1237, [fdSelectOffset]],
  ]);
  const topIndex = encodeIndex([concat([topDict, topMatrix])]);
  if (topIndex.length !== topPlaceholder.length) {
    throw new Error('El Top DICT CFF CID de prueba cambió de tamaño');
  }
  return concat([
    Uint8Array.of(1, 0, 4, 1),
    nameIndex,
    topIndex,
    stringIndex,
    globalSubrs,
    charStrings,
    charset,
    fdSelect,
    fontDictIndex,
    ...privateBlocks,
  ]);
}

export function buildCff(options: BuildCffOptions): Uint8Array {
  if (options.glyphs.length === 0) throw new Error('La fuente CFF de prueba necesita glifos');
  const customStrings: string[] = [];
  const customStringIndex = new Map<string, number>();
  const sids: number[] = [];
  for (let glyph = 0; glyph < options.glyphs.length; glyph++) {
    const entry = options.glyphs[glyph];
    if (entry === undefined) throw new Error('Falta un glifo CFF de prueba');
    if (glyph === 0) {
      sids.push(0);
      continue;
    }
    const standard = STANDARD_SID.get(entry.name);
    if (standard !== undefined) {
      sids.push(standard);
    } else {
      let stringSid = customStringIndex.get(entry.name);
      if (stringSid === undefined) {
        stringSid = STANDARD_STRINGS.length + customStrings.length;
        customStringIndex.set(entry.name, stringSid);
        customStrings.push(entry.name);
      }
      sids.push(stringSid);
    }
  }
  const encoder = new TextEncoder();
  const nameIndex = encodeIndex([encoder.encode('TestFont')]);
  const stringIndex = encodeIndex(customStrings.map((name) => encoder.encode(name)));
  const globalSubrs = encodeIndex(options.globalSubrs ?? []);
  const charStrings = encodeIndex(options.glyphs.map((glyph) => glyph.charstring));
  const charset = encodeCharset(sids, options.charsetFormat ?? 0);
  const encodingSpec = options.encoding ?? { kind: 'standard' as const };
  const encodingBytes = encodeEncoding(encodingSpec);
  const localSubrs = encodeIndex(options.localSubrs ?? []);
  const privateDictTemplate = encodeDict([
    [20, [options.defaultWidthX ?? 0]],
    [21, [options.nominalWidthX ?? 0]],
    [19, [0]],
  ]);
  const privateDict = encodeDict([
    [20, [options.defaultWidthX ?? 0]],
    [21, [options.nominalWidthX ?? 0]],
    [19, [privateDictTemplate.length]],
  ]);
  const topEntries = (encodingValue: number): readonly (readonly [number, readonly number[]])[] => [
    [17, [0]],
    [15, [0]],
    [16, [encodingValue]],
    [18, [privateDict.length, 0]],
  ];
  const matrix = Uint8Array.from(fontMatrix(options.matrix));
  const topLengthProbe = encodeIndex([concat([encodeDict(topEntries(0)), matrix])]);
  const fixedBefore =
    4 + nameIndex.length + topLengthProbe.length + stringIndex.length + globalSubrs.length;
  const charStringsOffset = fixedBefore;
  const charsetOffset = charStringsOffset + charStrings.length;
  const encodingOffsetStart = charsetOffset + charset.length;
  const encodingValue =
    encodingSpec.kind === 'expert' ? 1 : encodingSpec.kind === 'standard' ? 0 : encodingOffsetStart;
  const privateOffset = encodingOffsetStart + (encodingBytes?.length ?? 0);
  const topDict = encodeDict([
    [17, [charStringsOffset]],
    [15, [charsetOffset]],
    [16, [encodingValue]],
    [18, [privateDict.length, privateOffset]],
  ]);
  const topIndex = encodeIndex([concat([topDict, matrix])]);
  if (topIndex.length !== topLengthProbe.length) {
    throw new Error('El Top DICT CFF de prueba cambió de tamaño');
  }
  return concat([
    Uint8Array.of(1, 0, 4, 1),
    nameIndex,
    topIndex,
    stringIndex,
    globalSubrs,
    charStrings,
    charset,
    encodingBytes ?? new Uint8Array(0),
    privateDict,
    localSubrs,
  ]);
}
