export function type1Number(value: number): number[] {
  if (!Number.isInteger(value)) throw new Error('La prueba Type 1 solo codifica enteros');
  if (value >= -107 && value <= 107) return [value + 139];
  if (value >= 108 && value <= 1131) {
    const adjusted = value - 108;
    return [247 + (adjusted >> 8), adjusted & 0xff];
  }
  if (value <= -108 && value >= -1131) {
    const adjusted = -value - 108;
    return [251 + (adjusted >> 8), adjusted & 0xff];
  }
  return [255, (value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

export function type1Op(operator: number, escaped = false): number[] {
  return escaped ? [12, operator] : [operator];
}

export function type1Program(
  parts: readonly (number | readonly number[] | Uint8Array)[],
): Uint8Array {
  const flat: number[] = [];
  for (const part of parts) {
    if (typeof part === 'number') {
      for (const byte of type1Number(part)) flat.push(byte);
    } else {
      for (const value of part) flat.push(value);
    }
  }
  return Uint8Array.from(flat);
}

function encrypt(plain: Uint8Array, key: number): Uint8Array {
  const cipher = new Uint8Array(plain.length);
  let current = key;
  for (let index = 0; index < plain.length; index++) {
    const value = plain[index] ?? 0;
    const encrypted = (value ^ (current >> 8)) & 0xff;
    cipher[index] = encrypted;
    current = ((encrypted + current) * 52845 + 22719) & 0xffff;
  }
  return cipher;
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

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

export type Type1GlyphSpec = {
  readonly name: string;
  readonly charstring: Uint8Array;
};

export type BuildType1Options = {
  readonly glyphs: readonly Type1GlyphSpec[];
  readonly subrs?: readonly Uint8Array[];
  readonly lenIV?: number;
  readonly encoding?: 'standard' | readonly (readonly [number, string])[];
  readonly matrix?: string;
  readonly hexEexec?: boolean;
  readonly clearExtra?: string;
  readonly fontName?: string;
  readonly encryptedPrefix?: string;
  readonly encryptedSuffix?: string;
};

function encryptedCharstring(plain: Uint8Array, lenIV: number): Uint8Array {
  if (lenIV === -1) return plain;
  const prefix = new Uint8Array(lenIV);
  for (let index = 0; index < lenIV; index++) prefix[index] = (index + 0x41) & 0xff;
  return encrypt(concat([prefix, plain]), 4330);
}

export function buildType1(options: BuildType1Options): Uint8Array {
  const lenIV = options.lenIV ?? 4;
  const name = options.fontName ?? 'TestType1';
  const matrix = options.matrix ?? '0.001 0 0 0.001 0 0';
  let encodingText = '/Encoding StandardEncoding def\n';
  if (Array.isArray(options.encoding)) {
    const lines = ['/Encoding 256 array', '0 1 255 {1 index exch /.notdef put} for'];
    for (const [code, glyphName] of options.encoding) {
      lines.push(`dup ${code} /${glyphName} put`);
    }
    lines.push('readonly def');
    encodingText = `${lines.join('\n')}\n`;
  }
  const clear = ascii(
    `%!PS-AdobeFont-1.0: ${name} 1.0\n` +
      `/FontName /${name} def\n/FontType 1 def\n` +
      `/FontMatrix [${matrix}] readonly def\n` +
      `${encodingText}` +
      (options.clearExtra ?? '') +
      'currentfile eexec\n',
  );
  const subrs = options.subrs ?? [];
  const subrParts: Uint8Array[] = [];
  if (subrs.length > 0) {
    subrParts.push(ascii(`/Subrs ${subrs.length} array\n`));
    for (let index = 0; index < subrs.length; index++) {
      const subr = subrs[index];
      if (subr === undefined) throw new Error('Subrutina Type 1 de prueba ausente');
      const cipher = encryptedCharstring(subr, lenIV);
      subrParts.push(ascii(`dup ${index} ${cipher.length} RD `), cipher, ascii('\nNP\n'));
    }
  }
  const glyphParts: Uint8Array[] = [];
  addGlyphEntries(options.glyphs, glyphParts, lenIV);
  const encryptedPlain = concat([
    new Uint8Array([0x11, 0x22, 0x33, 0x44]),
    ascii(
      `\n/Private 12 dict dup begin\n/RD {string currentfile exch readstring pop} executeonly def\n` +
        `/ND {noaccess def} executeonly def\n/NP {noaccess put} executeonly def\n` +
        `/lenIV ${lenIV} def\n` +
        (options.encryptedPrefix ?? ''),
    ),
    ...subrParts,
    ascii(`/CharStrings ${options.glyphs.length} dict dup begin\n`),
    ...glyphParts,
    ascii(`end\nend\n${options.encryptedSuffix ?? ''}`),
  ]);
  const encrypted = encrypt(encryptedPlain, 55665);
  const eexecData = options.hexEexec === true ? hexEncode(encrypted) : encrypted;
  return concat([clear, eexecData]);
}

function addGlyphEntries(
  glyphs: readonly Type1GlyphSpec[],
  glyphParts: Uint8Array[],
  lenIV: number,
): void {
  for (const glyph of glyphs) {
    const cipher = encryptedCharstring(glyph.charstring, lenIV);
    glyphParts.push(ascii(`/${glyph.name} ${cipher.length} RD `), cipher, ascii('\nND\n'));
  }
}

function hexEncode(bytes: Uint8Array): Uint8Array {
  const lines: string[] = [];
  let line = '';
  const digits = '0123456789abcdef';
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index] ?? 0;
    line += (digits[byte >> 4] ?? '0') + (digits[byte & 0x0f] ?? '0');
    if (line.length >= 64) {
      lines.push(line);
      line = '';
    }
  }
  if (line.length > 0) lines.push(line);
  return ascii(`${lines.join('\n')}\ncleartomark\n`);
}
