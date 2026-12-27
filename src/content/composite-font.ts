import type { CosDocument } from '../cos/document.ts';
import type { PdfArray, PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { CharacterMap } from '../fonts/character-map.ts';
import { FontError } from '../fonts/font-error.ts';
import { resolveStandardFallback, type StandardFallbackFont } from '../fonts/standard-fonts.ts';
import { type ToUnicodeMap, parseToUnicodeMap } from '../fonts/to-unicode-map.ts';
import { parseCidMetrics, type CidMetrics } from './cid-metrics.ts';
import { createCidToGidMap, type CidToGidMap } from './cid-to-gid-map.ts';
import { loadCompositeEncoding } from './composite-encoding.ts';
import { EmbeddedProgram, scaleOutline } from './embedded-program.ts';
import type { FontProgram } from '../fonts/font-program.ts';
import type { Path } from './path.ts';
import type { FontProblemReporter, PdfFont, VerticalMetrics } from './simple-font.ts';

const CIDFONT_TYPE0 = 'CIDFontType0';
const CIDFONT_TYPE2 = 'CIDFontType2';
const BYTES_PER_CODE_KEY = 0x1_0000_0000;
const CODE_LIMIT_LENGTH = 4;
const MAX_CODE_VALUE_LENGTH = [0, 256, 65536, 16777216, 4294967296] as const;

export type CreateCompositeFontOptions = {
  readonly document: CosDocument;
  readonly dictionary: PdfDictionary;
  readonly name: string;
  readonly reporter: FontProblemReporter;
};

export type CreateCompositeFontResult = {
  readonly font: PdfFont;
  readonly issues: readonly string[];
};

const stubCompositeFont: PdfFont = {
  composite: true,
  vertical: false,
  usable: false,
  decode: () => false,
  advance: () => 0,
  verticalMetrics(_code, _length, out): void {
    out.displacement = 0;
    out.originX = 0;
    out.originY = 0;
  },
  outline: () => undefined,
  unicode: () => undefined,
};

function codeKey(code: number, length: number): number {
  return length * BYTES_PER_CODE_KEY + code;
}

function readName(document: CosDocument, object: PdfObject | undefined): string | undefined {
  if (object === undefined) return undefined;
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}

function readDictionary(
  document: CosDocument,
  object: PdfObject | undefined,
): PdfDictionary | undefined {
  if (object === undefined) return undefined;
  return asDictionary(document.resolve(object));
}

function readArray(document: CosDocument, object: PdfObject | undefined): PdfArray | undefined {
  if (object === undefined) return undefined;
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') return undefined;
  return value;
}

function readNumber(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): number | undefined {
  if (dictionary === undefined) return undefined;
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  return value;
}

function findProgram(
  descendant: PdfDictionary,
  descriptor: PdfDictionary | undefined,
  subtype: string,
): PdfObject | undefined {
  const keys =
    subtype === CIDFONT_TYPE2
      ? ['FontFile2', 'FontFile3', 'FontFile']
      : ['FontFile3', 'FontFile2', 'FontFile'];
  for (const key of keys) {
    const fromDescriptor = descriptor?.entries.get(key);
    if (fromDescriptor !== undefined && fromDescriptor !== null) return fromDescriptor;
    const direct = descendant.entries.get(key);
    if (direct !== undefined && direct !== null) return direct;
  }
  return undefined;
}

function readEntryName(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
): string | undefined {
  return readName(document, dictionary.entries.get(key));
}

class CompositeFont implements PdfFont {
  readonly composite = true;
  readonly usable = true;
  readonly vertical: boolean;
  private readonly outlines = new Map<number, Path | undefined>();
  private readonly unicodeCache = new Map<number, string | undefined>();
  private readonly cids = new Map<number, number>();
  private readonly document: CosDocument;
  private readonly name: string;
  private readonly encoding: CharacterMap;
  private readonly metrics: CidMetrics;
  private readonly reporter: FontProblemReporter;
  private readonly embedded: EmbeddedProgram<StandardFallbackFont> | undefined;
  private readonly cidToGidMap: CidToGidMap;
  private readonly toUnicodeObject: PdfObject | undefined;
  private readonly fallback: StandardFallbackFont | undefined;
  private toUnicodeChecked = false;
  private toUnicodeMap: ToUnicodeMap | undefined;

  constructor(options: {
    readonly document: CosDocument;
    readonly name: string;
    readonly encoding: CharacterMap;
    readonly metrics: CidMetrics;
    readonly reporter: FontProblemReporter;
    readonly programObject: PdfObject | undefined;
    readonly substitute: () => StandardFallbackFont | undefined;
    readonly cidToGidMap: CidToGidMap;
    readonly toUnicodeObject: PdfObject | undefined;
    readonly fallback: StandardFallbackFont | undefined;
  }) {
    this.document = options.document;
    this.name = options.name;
    this.encoding = options.encoding;
    this.metrics = options.metrics;
    this.reporter = options.reporter;
    if (options.programObject !== undefined) {
      this.embedded = new EmbeddedProgram({
        document: options.document,
        object: options.programObject,
        name: options.name,
        reporter: options.reporter,
        substitute: options.substitute,
      });
    }
    this.cidToGidMap = options.cidToGidMap;
    this.toUnicodeObject = options.toUnicodeObject;
    this.fallback = options.fallback;
    this.vertical = options.encoding.wMode;
  }

  decode(
    bytes: Uint8Array,
    offset: number,
    end: number,
    out: { code: number; length: number },
  ): boolean {
    return this.encoding.decode(bytes, offset, end, out);
  }

  advance(code: number, length: number): number {
    const cid = this.cidFor(code, length);
    return this.metrics.horizontalWidth(cid);
  }

  verticalMetrics(code: number, length: number, out: VerticalMetrics): void {
    const cid = this.cidFor(code, length);
    this.metrics.verticalMetrics(cid, out);
  }

  outline(code: number, length: number): Path | undefined {
    if (!Number.isInteger(length) || length < 1 || length > CODE_LIMIT_LENGTH) return undefined;
    if (!Number.isInteger(code) || code < 0 || code >= (MAX_CODE_VALUE_LENGTH[length] ?? 0)) {
      return undefined;
    }
    const key = codeKey(code, length);
    if (this.outlines.has(key)) {
      const cached = this.outlines.get(key);
      if (cached === undefined) this.embedded?.reportProblems();
      return cached;
    }
    const value = this.computeOutline(code, length);
    this.outlines.set(key, value);
    return value;
  }

  unicode(code: number, length: number): string | undefined {
    if (!Number.isInteger(length) || length < 1 || length > CODE_LIMIT_LENGTH) return undefined;
    if (!Number.isInteger(code) || code < 0 || code >= (MAX_CODE_VALUE_LENGTH[length] ?? 0)) {
      return undefined;
    }
    const key = codeKey(code, length);
    if (this.unicodeCache.has(key)) return this.unicodeCache.get(key);
    const value = this.computeUnicode(code, length);
    this.unicodeCache.set(key, value);
    return value;
  }

  private cidFor(code: number, length: number): number {
    const key = codeKey(code, length);
    const cached = this.cids.get(key);
    if (cached !== undefined) return cached;
    const cid = this.encoding.cidFor(code, length) ?? 0;
    this.cids.set(key, cid);
    return cid;
  }

  private computeOutline(code: number, length: number): Path | undefined {
    if (this.embedded === undefined) {
      return this.computeFallbackOutline(code, length, this.fallback);
    }
    const program = this.embedded.load();
    if (program === undefined) return undefined;
    if (program.kind === 'substitute') {
      return this.computeFallbackOutline(code, length, program.substitute);
    }
    const glyph = this.glyphForCid(program, this.cidFor(code, length));
    if (glyph === 0) return undefined;
    return this.embedded.outline(program, glyph);
  }

  private glyphForCid(program: FontProgram, cid: number): number {
    if (program.kind === 'truetype' || this.cidToGidMap.remaps()) {
      return this.cidToGidMap.glyphForCid(cid);
    }
    if (program.font.isCidKeyed) return program.font.glyphForCid(cid) ?? 0;
    return cid;
  }

  private computeFallbackOutline(
    code: number,
    length: number,
    fallback: StandardFallbackFont | undefined,
  ): Path | undefined {
    if (fallback === undefined) return undefined;
    try {
      const text = this.unicode(code, length);
      if (text === undefined) return undefined;
      const found = fallback.glyphForUnicode(text);
      if (found === undefined) return undefined;
      return scaleOutline(found.font.unitsPerEm, found.font.outline(found.glyph));
    } catch (error) {
      if (error instanceof FontError) {
        this.reporter.report(
          `No se pudo leer el glifo ${code} de la fuente /${this.name}: ${error.message}`,
        );
        return undefined;
      }
      throw error;
    }
  }

  private computeUnicode(code: number, length: number): string | undefined {
    this.ensureToUnicode();
    return this.toUnicodeMap?.lookup(code, length);
  }

  private ensureToUnicode(): void {
    if (this.toUnicodeChecked) return;
    this.toUnicodeChecked = true;
    const object = this.toUnicodeObject;
    if (object === undefined) return;
    try {
      const value = this.document.resolve(object);
      if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
        throw new FontError('El /ToUnicode no es un stream');
      }
      const bytes = this.document.readRetainedStream(value);
      const result = parseToUnicodeMap(bytes);
      this.toUnicodeMap = result.map;
      if (result.error !== undefined) {
        this.reporter.report(
          `No se pudo leer /ToUnicode de la fuente /${this.name}: ${result.error}`,
        );
      }
    } catch (error) {
      if (error instanceof PdfError || error instanceof FontError) {
        this.reporter.report(
          `No se pudo leer /ToUnicode de la fuente /${this.name}: ${error.message}`,
        );
      } else {
        this.toUnicodeChecked = false;
        throw error;
      }
    }
  }
}

function defaultMetrics(document: CosDocument): CidMetrics {
  return parseCidMetrics(document, {
    kind: 'dictionary',
    entries: new Map<string, PdfObject>(),
  });
}

export function createCompositeFont(
  options: CreateCompositeFontOptions,
): CreateCompositeFontResult {
  const { document, dictionary, name, reporter } = options;
  const issues: string[] = [];
  try {
    const encoding = loadCompositeEncoding(document, dictionary, name, issues);
    if (encoding === undefined) return { font: stubCompositeFont, issues };
    const descendantArray = readArray(document, dictionary.entries.get('DescendantFonts'));
    const descendant = readDictionary(document, descendantArray?.items[0]);
    if (descendant === undefined) {
      issues.push(`La fuente Type0 /${name} no tiene un diccionario /DescendantFonts válido`);
      return { font: stubCompositeFont, issues };
    }
    const subtype = readEntryName(document, descendant, 'Subtype');
    if (subtype !== CIDFONT_TYPE0 && subtype !== CIDFONT_TYPE2) {
      issues.push(
        `La fuente /${name} tiene un descendiente CID no admitido: ${subtype ?? 'desconocido'}`,
      );
      return { font: stubCompositeFont, issues };
    }
    let metrics: CidMetrics;
    try {
      metrics = parseCidMetrics(document, descendant);
    } catch (error) {
      if (error instanceof FontError || error instanceof PdfError) {
        issues.push(`No se pudieron leer las métricas de la fuente /${name}: ${error.message}`);
        metrics = defaultMetrics(document);
      } else {
        throw error;
      }
    }
    const descriptor = readDictionary(document, descendant.entries.get('FontDescriptor'));
    const programObject = findProgram(descendant, descriptor, subtype);
    const toUnicodeObject =
      dictionary.entries.get('ToUnicode') ?? descendant.entries.get('ToUnicode');
    const resolveFallback = () =>
      resolveStandardFallback({
        names: [name, readEntryName(document, descendant, 'BaseFont')],
        descriptorName:
          descriptor === undefined ? undefined : readEntryName(document, descriptor, 'FontName'),
        flags: readNumber(document, descriptor, 'Flags'),
        fontWeight: readNumber(document, descriptor, 'FontWeight'),
        italicAngle: readNumber(document, descriptor, 'ItalicAngle'),
      });
    const substitute = () => (toUnicodeObject === undefined ? undefined : resolveFallback());
    const fallback = programObject === undefined ? resolveFallback() : undefined;
    if (programObject === undefined && (fallback === undefined || toUnicodeObject === undefined)) {
      issues.push(
        `La fuente /${name} no tiene un programa de fuente incrustado (/FontFile2 o /FontFile3)`,
      );
    }
    const cidToGidMap = createCidToGidMap(
      document,
      subtype === CIDFONT_TYPE2 ? descendant.entries.get('CIDToGIDMap') : undefined,
      name,
      reporter,
    );
    const font = new CompositeFont({
      document,
      name,
      encoding,
      metrics,
      reporter,
      programObject,
      substitute,
      cidToGidMap,
      toUnicodeObject,
      fallback,
    });
    return { font, issues };
  } catch (error) {
    if (error instanceof FontError || error instanceof PdfError) {
      issues.push(`No se pudo leer la fuente Type0 /${name}: ${error.message}`);
      return { font: stubCompositeFont, issues };
    }
    throw error;
  }
}
