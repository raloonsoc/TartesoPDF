export const MAC_STANDARD_NAMES: readonly string[] =
  '.notdef .null nonmarkingreturn space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde Adieresis Aring Ccedilla Eacute Ntilde Odieresis Udieresis aacute agrave acircumflex adieresis atilde aring ccedilla eacute egrave ecircumflex edieresis iacute igrave icircumflex idieresis ntilde oacute ograve ocircumflex odieresis otilde uacute ugrave ucircumflex udieresis dagger degree cent sterling section bullet paragraph germandbls registered copyright trademark acute dieresis notequal AE Oslash infinity plusminus lessequal greaterequal yen mu partialdiff summation product pi integral ordfeminine ordmasculine Omega ae oslash questiondown exclamdown logicalnot radical florin approxequal Delta guillemotleft guillemotright ellipsis nonbreakingspace Agrave Atilde Otilde OE oe endash emdash quotedblleft quotedblright quoteleft quoteright divide lozenge ydieresis Ydieresis fraction currency guilsinglleft guilsinglright fi fl daggerdbl periodcentered quotesinglbase quotedblbase perthousand Acircumflex Ecircumflex Aacute Edieresis Egrave Iacute Icircumflex Idieresis Igrave Oacute Ocircumflex apple Ograve Uacute Ucircumflex Ugrave dotlessi circumflex tilde macron breve dotaccent ring cedilla hungarumlaut ogonek caron Lslash lslash Scaron scaron Zcaron zcaron brokenbar Eth eth Yacute yacute Thorn thorn minus multiply onesuperior twosuperior threesuperior onehalf onequarter threequarters franc Gbreve gbreve Idotaccent Scedilla scedilla Cacute cacute Ccaron ccaron dcroat'.split(
    ' ',
  );

const STANDARD_NAME_INDEX = new Map<string, number>();
for (let index = 0; index < MAC_STANDARD_NAMES.length; index++) {
  const name = MAC_STANDARD_NAMES[index];
  if (name !== undefined) STANDARD_NAME_INDEX.set(name, index);
}

export type TestPoint = {
  readonly x: number;
  readonly y: number;
  readonly onCurve?: boolean;
};

export type TestComponent = {
  readonly glyph: number;
  readonly dx?: number;
  readonly dy?: number;
  readonly parentPoint?: number;
  readonly childPoint?: number;
  readonly scale?: number;
  readonly xScale?: number;
  readonly yScale?: number;
  readonly matrix?: readonly [number, number, number, number];
  readonly scaledOffset?: boolean;
  readonly unscaledOffset?: boolean;
  readonly forceWords?: boolean;
};

export type TestGlyph =
  | { readonly kind: 'empty' }
  | { readonly kind: 'simple'; readonly contours: readonly (readonly TestPoint[])[] }
  | { readonly kind: 'composite'; readonly components: readonly TestComponent[] }
  | { readonly kind: 'raw'; readonly data: Uint8Array };

export type TestCmapMapping = readonly [number, number];

export type TestCmapStructured = {
  readonly platform: number;
  readonly encoding: number;
  readonly format: 0 | 4 | 6 | 12;
  readonly mappings: readonly TestCmapMapping[];
  readonly mode?: 'delta' | 'rangeOffset';
  readonly lengthOverride?: number;
  readonly numGroupsOverride?: number;
};

export type TestCmapRaw = {
  readonly platform: number;
  readonly encoding: number;
  readonly raw: Uint8Array;
};

export type TestCmap = TestCmapStructured | TestCmapRaw;

export type TestPost =
  | { readonly version: 1 }
  | { readonly version: 2; readonly names: readonly string[] }
  | { readonly version: 3 }
  | { readonly raw: Uint8Array };

export type Container = 'truetype' | 'true' | 'ttcf' | 'otto';

export type BuildTrueTypeOptions = {
  readonly glyphs: readonly TestGlyph[];
  readonly unitsPerEm?: number;
  readonly cmaps?: readonly TestCmap[];
  readonly advances?: readonly number[];
  readonly post?: TestPost;
  readonly locaFormat?: 'short' | 'long';
  readonly maxpNumGlyphs?: number;
  readonly locaOffsets?: readonly number[];
  readonly omitTables?: readonly string[];
  readonly tableOverrides?: Readonly<Record<string, Uint8Array>>;
  readonly tableLengthOverrides?: Readonly<Record<string, number>>;
  readonly container?: Container;
};

const F2DOT14_SCALE = 16384;
const TABLE_ALIGNMENT = 4;
const SFNT_TRUETYPE = 0x00010000;
const SFNT_TRUE = 0x74727565;
const SFNT_OTTO = 0x4f54544f;
const SFNT_TTCF = 0x74746366;
const TTC_HEADER_SIZE = 16;
const FLAG_ON_CURVE = 0x01;
const FLAG_X_SHORT = 0x02;
const FLAG_Y_SHORT = 0x04;
const FLAG_REPEAT = 0x08;
const FLAG_X_SAME_OR_POSITIVE = 0x10;
const FLAG_Y_SAME_OR_POSITIVE = 0x20;
const COMPOUND_ARG_1_AND_2_ARE_WORDS = 0x0001;
const COMPOUND_ARGS_ARE_XY_VALUES = 0x0002;
const COMPOUND_WE_HAVE_A_SCALE = 0x0008;
const COMPOUND_MORE_COMPONENTS = 0x0020;
const COMPOUND_WE_HAVE_AN_X_AND_Y_SCALE = 0x0040;
const COMPOUND_WE_HAVE_A_TWO_BY_TWO = 0x0080;
const COMPOUND_SCALED_COMPONENT_OFFSET = 0x0800;
const COMPOUND_UNSCALED_COMPONENT_OFFSET = 0x1000;

class ByteWriter {
  private readonly data: number[] = [];

  get length(): number {
    return this.data.length;
  }

  u8(value: number): void {
    this.data.push(value & 0xff);
  }

  i8(value: number): void {
    this.u8(value);
  }

  u16(value: number): void {
    this.data.push((value >>> 8) & 0xff, value & 0xff);
  }

  i16(value: number): void {
    this.u16(value & 0xffff);
  }

  u32(value: number): void {
    this.data.push(
      (value >>> 24) & 0xff,
      (value >>> 16) & 0xff,
      (value >>> 8) & 0xff,
      value & 0xff,
    );
  }

  raw(bytes: Uint8Array | readonly number[]): void {
    for (const byte of bytes) this.data.push(byte & 0xff);
  }

  toBytes(): Uint8Array {
    return Uint8Array.from(this.data);
  }
}

function encodeAscii(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index++) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function tableChecksum(data: Uint8Array): number {
  let sum = 0;
  for (let offset = 0; offset < data.length; offset += 4) {
    const b0 = data[offset] ?? 0;
    const b1 = data[offset + 1] ?? 0;
    const b2 = data[offset + 2] ?? 0;
    const b3 = data[offset + 3] ?? 0;
    const word = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3;
    sum = (sum + (word >>> 0)) >>> 0;
  }
  return sum >>> 0;
}

function writeF2Dot14(writer: ByteWriter, value: number): void {
  const fixed = Math.round(value * F2DOT14_SCALE);
  if (fixed < -32768 || fixed > 32767) {
    throw new Error(`Valor f2dot14 fuera de rango: ${value}`);
  }
  writer.i16(fixed);
}

function encodeSimpleGlyph(contours: readonly (readonly TestPoint[])[]): Uint8Array {
  const writer = new ByteWriter();
  const points: TestPoint[] = [];
  const ends: number[] = [];
  for (const contour of contours) {
    if (contour.length === 0) throw new Error('Un contorno de prueba no puede estar vacío');
    for (const point of contour) points.push(point);
    ends.push(points.length - 1);
    if (points.length > 0x10000) throw new Error('El glifo de prueba tiene demasiados puntos');
  }
  writer.i16(contours.length);
  if (contours.length === 0) {
    writer.i16(0);
    writer.i16(0);
    writer.i16(0);
    writer.i16(0);
    return writer.toBytes();
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const point of points) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  writer.i16(minX);
  writer.i16(minY);
  writer.i16(maxX);
  writer.i16(maxY);
  for (const end of ends) writer.u16(end);
  writer.u16(0);
  const flags: number[] = [];
  const xWriter = new ByteWriter();
  const yWriter = new ByteWriter();
  let previousX = 0;
  let previousY = 0;
  for (const point of points) {
    let flag = point.onCurve === false ? 0 : FLAG_ON_CURVE;
    const dx = point.x - previousX;
    const dy = point.y - previousY;
    previousX = point.x;
    previousY = point.y;
    if (dx === 0) {
      flag |= FLAG_X_SAME_OR_POSITIVE;
    } else if (dx >= -255 && dx <= 255) {
      flag |= FLAG_X_SHORT;
      if (dx > 0) flag |= FLAG_X_SAME_OR_POSITIVE;
      xWriter.u8(Math.abs(dx));
    } else {
      xWriter.i16(dx);
    }
    if (dy === 0) {
      flag |= FLAG_Y_SAME_OR_POSITIVE;
    } else if (dy >= -255 && dy <= 255) {
      flag |= FLAG_Y_SHORT;
      if (dy > 0) flag |= FLAG_Y_SAME_OR_POSITIVE;
      yWriter.u8(Math.abs(dy));
    } else {
      yWriter.i16(dy);
    }
    flags.push(flag);
  }
  const flagsWriter = new ByteWriter();
  let index = 0;
  while (index < flags.length) {
    const flag = flags[index];
    if (flag === undefined) throw new Error('Faltan banderas en el glifo de prueba');
    let run = 1;
    while (index + run < flags.length && run < 256 && flags[index + run] === flag) run++;
    if (run > 1) {
      flagsWriter.u8(flag | FLAG_REPEAT);
      flagsWriter.u8(run - 1);
    } else {
      flagsWriter.u8(flag);
    }
    index += run;
  }
  writer.raw(flagsWriter.toBytes());
  writer.raw(xWriter.toBytes());
  writer.raw(yWriter.toBytes());
  return writer.toBytes();
}

function encodeCompositeGlyph(components: readonly TestComponent[]): Uint8Array {
  if (components.length === 0) throw new Error('Un glifo compuesto necesita componentes');
  const writer = new ByteWriter();
  writer.i16(-1);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  for (let index = 0; index < components.length; index++) {
    const component = components[index];
    if (component === undefined) throw new Error('Falta un componente del glifo compuesto');
    const anchor = component.parentPoint !== undefined || component.childPoint !== undefined;
    const dx = component.dx ?? 0;
    const dy = component.dy ?? 0;
    const parent = component.parentPoint ?? 0;
    const child = component.childPoint ?? 0;
    let useWords = component.forceWords === true;
    if (anchor) {
      if (parent > 0xff || child > 0xff) useWords = true;
    } else if (dx < -128 || dx > 127 || dy < -128 || dy > 127) {
      useWords = true;
    }
    let flags = 0;
    if (useWords) flags |= COMPOUND_ARG_1_AND_2_ARE_WORDS;
    if (!anchor) flags |= COMPOUND_ARGS_ARE_XY_VALUES;
    if (index < components.length - 1) flags |= COMPOUND_MORE_COMPONENTS;
    if (component.scale !== undefined) flags |= COMPOUND_WE_HAVE_A_SCALE;
    else if (component.xScale !== undefined || component.yScale !== undefined) {
      flags |= COMPOUND_WE_HAVE_AN_X_AND_Y_SCALE;
    } else if (component.matrix !== undefined) {
      flags |= COMPOUND_WE_HAVE_A_TWO_BY_TWO;
    }
    if (component.scaledOffset === true) flags |= COMPOUND_SCALED_COMPONENT_OFFSET;
    if (component.unscaledOffset === true) flags |= COMPOUND_UNSCALED_COMPONENT_OFFSET;
    writer.u16(flags);
    writer.u16(component.glyph);
    if (anchor) {
      if (useWords) {
        writer.u16(parent);
        writer.u16(child);
      } else {
        writer.u8(parent);
        writer.u8(child);
      }
    } else if (useWords) {
      writer.i16(dx);
      writer.i16(dy);
    } else {
      writer.i8(dx);
      writer.i8(dy);
    }
    if (component.scale !== undefined) {
      writeF2Dot14(writer, component.scale);
    } else if (component.xScale !== undefined || component.yScale !== undefined) {
      writeF2Dot14(writer, component.xScale ?? 1);
      writeF2Dot14(writer, component.yScale ?? 1);
    } else if (component.matrix !== undefined) {
      const [xScale, scale01, scale10, yScale] = component.matrix;
      writeF2Dot14(writer, xScale);
      writeF2Dot14(writer, scale01);
      writeF2Dot14(writer, scale10);
      writeF2Dot14(writer, yScale);
    }
  }
  return writer.toBytes();
}

function encodeGlyph(glyph: TestGlyph): Uint8Array {
  switch (glyph.kind) {
    case 'empty':
      return new Uint8Array(0);
    case 'raw':
      return glyph.data;
    case 'simple':
      return encodeSimpleGlyph(glyph.contours);
    case 'composite':
      return encodeCompositeGlyph(glyph.components);
  }
}

function sortedMappings(
  mappings: readonly TestCmapMapping[],
  maxCode: number,
  maxGlyph: number,
): { code: number; glyph: number }[] {
  const entries = mappings.map(([code, glyph]) => ({ code, glyph }));
  entries.sort((left, right) => left.code - right.code);
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (entry === undefined) throw new Error('Faltan asignaciones en el cmap de prueba');
    if (!Number.isInteger(entry.code) || entry.code < 0 || entry.code > maxCode) {
      throw new Error(`Código fuera de rango para el cmap de prueba: ${entry.code}`);
    }
    if (!Number.isInteger(entry.glyph) || entry.glyph < 0 || entry.glyph > maxGlyph) {
      throw new Error(`Glifo fuera de rango para el cmap de prueba: ${entry.glyph}`);
    }
    const previous = entries[index - 1];
    if (previous !== undefined && previous.code === entry.code) {
      throw new Error(`Código duplicado en el cmap de prueba: ${entry.code}`);
    }
  }
  return entries;
}

function encodeFormat0(cmap: TestCmapStructured): Uint8Array {
  const entries = sortedMappings(cmap.mappings, 0xff, 0xff);
  const glyphs = new Uint8Array(256);
  for (const entry of entries) glyphs[entry.code] = entry.glyph;
  const writer = new ByteWriter();
  writer.u16(0);
  writer.u16(cmap.lengthOverride ?? 262);
  writer.u16(0);
  writer.raw(glyphs);
  return writer.toBytes();
}

type Segment4 = {
  start: number;
  end: number;
  delta: number;
  glyphs: readonly number[] | undefined;
};

function encodeFormat4(cmap: TestCmapStructured): Uint8Array {
  const entries = sortedMappings(cmap.mappings, 0xffff, 0xffff);
  const mode = cmap.mode ?? 'delta';
  const segments: Segment4[] = [];
  if (mode === 'delta') {
    for (const entry of entries) {
      const delta = (entry.glyph - entry.code) & 0xffff;
      const last = segments[segments.length - 1];
      if (
        last !== undefined &&
        last.glyphs === undefined &&
        last.delta === delta &&
        last.end + 1 === entry.code
      ) {
        last.end = entry.code;
      } else {
        segments.push({ start: entry.code, end: entry.code, delta, glyphs: undefined });
      }
    }
  } else {
    for (const entry of entries) {
      const last = segments[segments.length - 1];
      if (last !== undefined && last.glyphs !== undefined && last.end + 1 === entry.code) {
        last.end = entry.code;
        last.glyphs = [...last.glyphs, entry.glyph];
      } else {
        segments.push({ start: entry.code, end: entry.code, delta: 0, glyphs: [entry.glyph] });
      }
    }
  }
  const lastSegment = segments[segments.length - 1];
  if (lastSegment === undefined || lastSegment.end !== 0xffff) {
    segments.push({ start: 0xffff, end: 0xffff, delta: 1, glyphs: undefined });
  }
  const segCount = segments.length;
  const endCodeStart = 14;
  const padPosition = endCodeStart + segCount * 2;
  const startCodeStart = padPosition + 2;
  const idDeltaStart = startCodeStart + segCount * 2;
  const idRangeOffsetStart = idDeltaStart + segCount * 2;
  const glyphIdArrayStart = idRangeOffsetStart + segCount * 2;
  let glyphCount = 0;
  for (const segment of segments) glyphCount += segment.glyphs?.length ?? 0;
  const totalLength = glyphIdArrayStart + glyphCount * 2;
  const writer = new ByteWriter();
  writer.u16(4);
  writer.u16(cmap.lengthOverride ?? totalLength);
  writer.u16(0);
  writer.u16(segCount * 2);
  writer.u16(0);
  writer.u16(0);
  writer.u16(0);
  for (const segment of segments) writer.u16(segment.end);
  writer.u16(0);
  for (const segment of segments) writer.u16(segment.start);
  for (const segment of segments) {
    writer.i16(segment.delta >= 0x8000 ? segment.delta - 0x10000 : segment.delta);
  }
  let glyphOffset = 0;
  for (let index = 0; index < segCount; index++) {
    const segment = segments[index];
    if (segment === undefined) throw new Error('Falta un segmento en el cmap de prueba');
    if (segment.glyphs === undefined) {
      writer.u16(0);
      continue;
    }
    const entryPosition = idRangeOffsetStart + index * 2;
    const arrayPosition = glyphIdArrayStart + glyphOffset * 2;
    const rangeOffset = arrayPosition - entryPosition;
    if (rangeOffset > 0xffff) throw new Error('idRangeOffset no cabe en 16 bits');
    writer.u16(rangeOffset);
    glyphOffset += segment.glyphs.length;
  }
  for (const segment of segments) {
    if (segment.glyphs === undefined) continue;
    for (const glyph of segment.glyphs) writer.u16(glyph);
  }
  return writer.toBytes();
}

function encodeFormat6(cmap: TestCmapStructured): Uint8Array {
  const entries = sortedMappings(cmap.mappings, 0xffff, 0xffff);
  let firstCode = 0;
  let entryCount = 0;
  if (entries.length > 0) {
    const first = entries[0];
    const last = entries[entries.length - 1];
    if (first === undefined || last === undefined) throw new Error('Cmap 6 vacío inesperado');
    firstCode = first.code;
    entryCount = last.code - first.code + 1;
    if (entryCount > 0xffff) throw new Error('El cmap 6 de prueba no cabe en 16 bits');
  }
  const glyphs = new Uint16Array(entryCount);
  for (const entry of entries) glyphs[entry.code - firstCode] = entry.glyph;
  const writer = new ByteWriter();
  writer.u16(6);
  writer.u16(cmap.lengthOverride ?? 10 + entryCount * 2);
  writer.u16(0);
  writer.u16(firstCode);
  writer.u16(entryCount);
  for (const glyph of glyphs) writer.u16(glyph);
  return writer.toBytes();
}

function encodeFormat12(cmap: TestCmapStructured): Uint8Array {
  const entries = sortedMappings(cmap.mappings, 0xffffffff, 0xffffffff);
  const groups: { start: number; end: number; startGlyph: number }[] = [];
  for (const entry of entries) {
    const last = groups[groups.length - 1];
    if (
      last !== undefined &&
      last.end + 1 === entry.code &&
      last.startGlyph + (entry.code - last.start) === entry.glyph
    ) {
      last.end = entry.code;
    } else {
      groups.push({ start: entry.code, end: entry.code, startGlyph: entry.glyph });
    }
  }
  const writer = new ByteWriter();
  writer.u16(12);
  writer.u16(0);
  writer.u32(16 + groups.length * 12);
  writer.u32(0);
  writer.u32(cmap.numGroupsOverride ?? groups.length);
  for (const group of groups) {
    writer.u32(group.start);
    writer.u32(group.end);
    writer.u32(group.startGlyph);
  }
  return writer.toBytes();
}

function encodeStructuredCmap(cmap: TestCmapStructured): Uint8Array {
  switch (cmap.format) {
    case 0:
      return encodeFormat0(cmap);
    case 4:
      return encodeFormat4(cmap);
    case 6:
      return encodeFormat6(cmap);
    case 12:
      return encodeFormat12(cmap);
  }
}

function encodeCmapTable(cmaps: readonly TestCmap[]): Uint8Array {
  const subtables: Uint8Array[] = [];
  for (const cmap of cmaps) {
    subtables.push('raw' in cmap ? cmap.raw : encodeStructuredCmap(cmap));
  }
  const writer = new ByteWriter();
  writer.u16(0);
  writer.u16(cmaps.length);
  let offset = 4 + cmaps.length * 8;
  for (let index = 0; index < cmaps.length; index++) {
    const cmap = cmaps[index];
    const subtable = subtables[index];
    if (cmap === undefined || subtable === undefined) throw new Error('Cmap de prueba incompleto');
    writer.u16(cmap.platform);
    writer.u16(cmap.encoding);
    writer.u32(offset);
    offset += subtable.length;
  }
  for (const subtable of subtables) writer.raw(subtable);
  return writer.toBytes();
}

function encodePost(post: TestPost): Uint8Array {
  if ('raw' in post) return post.raw;
  const writer = new ByteWriter();
  if (post.version === 1) writer.u32(0x00010000);
  else if (post.version === 2) writer.u32(0x00020000);
  else writer.u32(0x00030000);
  writer.u32(0);
  writer.i16(0);
  writer.i16(0);
  writer.u32(0);
  writer.u32(0);
  writer.u32(0);
  writer.u32(0);
  writer.u32(0);
  if (post.version !== 2) return writer.toBytes();
  if (post.names.length > 0xffff)
    throw new Error('La tabla post de prueba tiene demasiados glifos');
  writer.u16(post.names.length);
  const customIndices = new Map<string, number>();
  const customNames: string[] = [];
  const indices: number[] = [];
  for (const name of post.names) {
    const standard = STANDARD_NAME_INDEX.get(name);
    if (standard !== undefined) {
      indices.push(standard);
      continue;
    }
    let customIndex = customIndices.get(name);
    if (customIndex === undefined) {
      customIndex = 258 + customNames.length;
      customIndices.set(name, customIndex);
      customNames.push(name);
    }
    indices.push(customIndex);
  }
  for (const index of indices) writer.u16(index);
  for (const name of customNames) {
    const bytes = encodeAscii(name);
    if (bytes.length > 255) throw new Error('Nombre post demasiado largo');
    writer.u8(bytes.length);
    writer.raw(bytes);
  }
  return writer.toBytes();
}

function encodeHead(unitsPerEm: number, locaFormat: 'short' | 'long'): Uint8Array {
  const writer = new ByteWriter();
  writer.u32(0x00010000);
  writer.u32(0);
  writer.u32(0);
  writer.u32(0x5f0f3cf5);
  writer.u16(0);
  writer.u16(unitsPerEm);
  writer.u32(0);
  writer.u32(0);
  writer.u32(0);
  writer.u32(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.u16(0);
  writer.u16(0);
  writer.i16(0);
  writer.i16(locaFormat === 'long' ? 1 : 0);
  writer.i16(0);
  return writer.toBytes();
}

function encodeMaxp(numGlyphs: number): Uint8Array {
  const writer = new ByteWriter();
  writer.u32(0x00010000);
  writer.u16(numGlyphs);
  for (let index = 0; index < 13; index++) writer.u16(0);
  return writer.toBytes();
}

function encodeHhea(numberOfHMetrics: number): Uint8Array {
  const writer = new ByteWriter();
  writer.u32(0x00010000);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.u16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.i16(0);
  writer.u16(numberOfHMetrics);
  return writer.toBytes();
}

function encodeHmtx(advances: readonly number[], glyphCount: number): Uint8Array {
  const writer = new ByteWriter();
  for (const advance of advances) {
    writer.u16(advance);
    writer.i16(0);
  }
  for (let index = advances.length; index < glyphCount; index++) writer.i16(0);
  return writer.toBytes();
}

function encodeLoca(offsets: readonly number[], format: 'short' | 'long'): Uint8Array {
  const writer = new ByteWriter();
  for (const offset of offsets) {
    if (format === 'short') {
      if (offset < 0 || offset % 2 !== 0 || offset / 2 > 0xffff) {
        throw new Error(`Desplazamiento loca corto no representable: ${offset}`);
      }
      writer.u16(offset / 2);
    } else {
      if (offset < 0 || offset > 0xffffffff) {
        throw new Error(`Desplazamiento loca largo no representable: ${offset}`);
      }
      writer.u32(offset);
    }
  }
  return writer.toBytes();
}

function containerVersion(container: Container): number {
  switch (container) {
    case 'truetype':
    case 'ttcf':
      return SFNT_TRUETYPE;
    case 'true':
      return SFNT_TRUE;
    case 'otto':
      return SFNT_OTTO;
  }
}

function assembleSfnt(
  tables: ReadonlyMap<string, Uint8Array>,
  container: Container,
  lengthOverrides: Readonly<Record<string, number>>,
): Uint8Array {
  const tags = [...tables.keys()].sort();
  const headerSize = 12 + tags.length * 16;
  const offsets = new Map<string, number>();
  let cursor = headerSize;
  for (const tag of tags) {
    const data = tables.get(tag);
    if (data === undefined) throw new Error(`Falta la tabla ${tag}`);
    offsets.set(tag, cursor);
    cursor += Math.ceil(data.length / TABLE_ALIGNMENT) * TABLE_ALIGNMENT;
  }
  const writer = new ByteWriter();
  writer.u32(containerVersion(container));
  writer.u16(tags.length);
  writer.u16(0);
  writer.u16(0);
  writer.u16(0);
  for (const tag of tags) {
    const data = tables.get(tag);
    const offset = offsets.get(tag);
    if (data === undefined || offset === undefined) throw new Error(`Tabla mal construida: ${tag}`);
    writer.raw(encodeAscii(tag));
    writer.u32(tableChecksum(data));
    writer.u32(offset);
    writer.u32(lengthOverrides[tag] ?? data.length);
  }
  for (const tag of tags) {
    const data = tables.get(tag);
    if (data === undefined) throw new Error(`Falta la tabla ${tag}`);
    writer.raw(data);
    while (writer.length % TABLE_ALIGNMENT !== 0) writer.u8(0);
  }
  const font = writer.toBytes();
  if (container !== 'ttcf') return font;
  const ttc = new ByteWriter();
  ttc.u32(SFNT_TTCF);
  ttc.u32(0x00010000);
  ttc.u32(1);
  ttc.u32(TTC_HEADER_SIZE);
  ttc.raw(font);
  const wrapped = ttc.toBytes();
  const view = new DataView(wrapped.buffer, wrapped.byteOffset, wrapped.byteLength);
  for (let index = 0; index < tags.length; index++) {
    const recordOffset = TTC_HEADER_SIZE + 12 + index * 16;
    const offset = view.getUint32(recordOffset + 8, false);
    view.setUint32(recordOffset + 8, offset + TTC_HEADER_SIZE, false);
  }
  return wrapped;
}

export function buildTrueTypeFont(options: BuildTrueTypeOptions): Uint8Array {
  const glyphs = options.glyphs;
  const glyf = new ByteWriter();
  const offsets = [0];
  for (const glyph of glyphs) {
    glyf.raw(encodeGlyph(glyph));
    while (glyf.length % TABLE_ALIGNMENT !== 0) glyf.u8(0);
    offsets.push(glyf.length);
  }
  const locaFormat = options.locaFormat ?? 'short';
  const locaOffsets = options.locaOffsets ?? offsets;
  if (locaOffsets.length !== glyphs.length + 1) {
    throw new Error('locaOffsets debe tener un elemento más que glifos');
  }
  const tables = new Map<string, Uint8Array>();
  tables.set('head', encodeHead(options.unitsPerEm ?? 1000, locaFormat));
  tables.set('maxp', encodeMaxp(options.maxpNumGlyphs ?? glyphs.length));
  tables.set('loca', encodeLoca(locaOffsets, locaFormat));
  tables.set('glyf', glyf.toBytes());
  if (options.advances !== undefined) {
    if (options.advances.length > glyphs.length) {
      throw new Error('El constructor de pruebas recibió más avances que glifos');
    }
    tables.set('hhea', encodeHhea(options.advances.length));
    tables.set('hmtx', encodeHmtx(options.advances, glyphs.length));
  }
  if (options.cmaps !== undefined && options.cmaps.length > 0) {
    tables.set('cmap', encodeCmapTable(options.cmaps));
  }
  if (options.post !== undefined) tables.set('post', encodePost(options.post));
  for (const tag of options.omitTables ?? []) tables.delete(tag);
  if (options.tableOverrides !== undefined) {
    for (const [tag, data] of Object.entries(options.tableOverrides)) tables.set(tag, data);
  }
  return assembleSfnt(tables, options.container ?? 'truetype', options.tableLengthOverrides ?? {});
}
