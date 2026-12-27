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
  const topLengthProbe = encodeIndex([encodeDict(topEntries(0))]);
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
  const topIndex = encodeIndex([topDict]);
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
