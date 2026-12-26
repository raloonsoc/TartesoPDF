import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { baseEncoding } from '../fonts/encodings.ts';
import { FontError } from '../fonts/font-error.ts';
import { unicodeForGlyphName } from '../fonts/glyph-names.ts';
import { glyphForCode, type SimpleEncoding } from '../fonts/simple-truetype.ts';
import { parseTrueType, type TrueTypeFont } from '../fonts/truetype.ts';
import { parseFontEncoding } from './font-encoding.ts';
import { parseFontWidths, type ParsedWidths } from './font-widths.ts';
import type { Path } from './path.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { parseToUnicode } from './to-unicode.ts';

export type PdfFont = {
  readonly bytesPerCode: 1;
  advance(code: number): number;
  outline(code: number): Path | undefined;
  unicode(code: number): string | undefined;
};

export class FontProblemReporter {
  private recorder: ProblemRecorder | undefined;
  private readonly reported = new Set<string>();

  attach(recorder: ProblemRecorder): void {
    if (this.recorder === recorder) return;
    this.recorder = recorder;
    this.reported.clear();
  }

  report(message: string): void {
    if (this.recorder === undefined || this.reported.has(message)) return;
    this.reported.add(message);
    addProblem(this.recorder, message);
  }
}

export type SimpleFontOptions = {
  readonly document: CosDocument;
  readonly name: string;
  readonly encoding: SimpleEncoding;
  readonly encodingNames: readonly (string | undefined)[] | undefined;
  readonly hasEncoding: boolean;
  readonly symbolic: boolean;
  readonly widths: ParsedWidths;
  readonly fontFile2: PdfObject | undefined;
  readonly toUnicode: PdfObject | undefined;
  readonly reporter: FontProblemReporter;
};

const SIMPLE_CODE_COUNT = 256;

export function createSimpleFont(options: SimpleFontOptions): PdfFont {
  return new SimpleFont(options);
}

class SimpleFont implements PdfFont {
  readonly bytesPerCode: 1 = 1;
  private readonly outlines = new Map<number, Path | undefined>();
  private readonly unicodeCache = new Map<number, string | undefined>();
  private programChecked = false;
  private program: TrueTypeFont | undefined;
  private programIssue: string | undefined;
  private toUnicodeChecked = false;
  private toUnicodeMap: readonly (string | undefined)[] | undefined;

  constructor(private readonly options: SimpleFontOptions) {}

  advance(code: number): number {
    if (!Number.isInteger(code) || code < 0) return 0;
    const widths = this.options.widths;
    if (widths.present) {
      if (code < SIMPLE_CODE_COUNT) return widths.widths[code] ?? widths.missingWidth;
      return widths.missingWidth;
    }
    if (code >= SIMPLE_CODE_COUNT) return 0;
    const program = this.ensureProgram();
    if (program === undefined) return 0;
    const glyph = glyphForCode(program, this.options.encoding, code);
    if (glyph === 0) return 0;
    return program.advanceWidth(glyph) / program.unitsPerEm;
  }

  outline(code: number): Path | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= SIMPLE_CODE_COUNT) return undefined;
    if (this.outlines.has(code)) {
      const cached = this.outlines.get(code);
      if (cached === undefined && this.programIssue !== undefined) {
        this.options.reporter.report(this.programIssue);
      }
      return cached;
    }
    const value = this.computeOutline(code);
    this.outlines.set(code, value);
    return value;
  }

  unicode(code: number): string | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= SIMPLE_CODE_COUNT) return undefined;
    if (this.unicodeCache.has(code)) return this.unicodeCache.get(code);
    const value = this.computeUnicode(code);
    this.unicodeCache.set(code, value);
    return value;
  }

  private computeOutline(code: number): Path | undefined {
    if (this.options.fontFile2 === undefined) return undefined;
    const program = this.ensureProgram();
    if (program === undefined) return undefined;
    const glyph = glyphForCode(program, this.options.encoding, code);
    if (glyph === 0) return undefined;
    try {
      const outline = program.outline(glyph);
      if (outline.verbs.length === 0) return undefined;
      const scale = 1 / program.unitsPerEm;
      const points = new Float64Array(outline.points.length);
      for (let index = 0; index < outline.points.length; index++) {
        points[index] = (outline.points[index] ?? 0) * scale;
      }
      return { verbs: outline.verbs, points };
    } catch (error) {
      if (error instanceof FontError) {
        this.options.reporter.report(
          `No se pudo leer el glifo ${code} de la fuente /${this.options.name}: ${error.message}`,
        );
        return undefined;
      }
      throw error;
    }
  }

  private ensureProgram(): TrueTypeFont | undefined {
    if (!this.programChecked) {
      this.programChecked = true;
      const fontFile2 = this.options.fontFile2;
      if (fontFile2 !== undefined) {
        try {
          const stream = this.options.document.resolve(fontFile2);
          if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
            throw new FontError('El /FontFile2 no es un stream');
          }
          const bytes = this.options.document.readStream(stream);
          this.program = parseTrueType(bytes);
        } catch (error) {
          if (error instanceof FontError || error instanceof PdfError) {
            this.programIssue = `No se pudo leer el programa de la fuente /${this.options.name}: ${error.message}`;
          } else {
            throw error;
          }
        }
      }
    }
    if (this.programIssue !== undefined) this.options.reporter.report(this.programIssue);
    return this.program;
  }

  private computeUnicode(code: number): string | undefined {
    this.ensureToUnicode();
    const mapped = this.toUnicodeMap?.[code];
    if (mapped !== undefined) return mapped;
    let name: string | undefined;
    if (this.options.encodingNames !== undefined) {
      name = this.options.encodingNames[code];
    } else if (!this.options.symbolic && !this.options.hasEncoding) {
      name = baseEncoding('StandardEncoding')[code];
    }
    if (name === undefined || name.length === 0) return undefined;
    return unicodeForGlyphName(name);
  }

  private ensureToUnicode(): void {
    if (this.toUnicodeChecked) return;
    this.toUnicodeChecked = true;
    const toUnicodeObject = this.options.toUnicode;
    if (toUnicodeObject === undefined) return;
    try {
      const value = this.options.document.resolve(toUnicodeObject);
      if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
        throw new FontError('El /ToUnicode no es un stream');
      }
      const bytes = this.options.document.readStream(value);
      const result = parseToUnicode(bytes);
      this.toUnicodeMap = result.entries;
      if (result.error !== undefined) {
        this.options.reporter.report(
          `No se pudo leer /ToUnicode de la fuente /${this.options.name}: ${result.error}`,
        );
      }
    } catch (error) {
      if (error instanceof PdfError || error instanceof FontError) {
        this.options.reporter.report(
          `No se pudo leer /ToUnicode de la fuente /${this.options.name}: ${error.message}`,
        );
      } else {
        throw error;
      }
    }
  }
}

export type LoadedFont = {
  readonly font: PdfFont;
  readonly composite: boolean;
};

export const MAX_CACHED_FONTS = 1024;

const FLAG_SYMBOLIC = 4;
const FLAG_NONSYMBOLIC = 32;
const TYPE0_SUBTYPE = 'Type0';
const TYPE3_SUBTYPE = 'Type3';
const FONTFILE2_KEY = 'FontFile2';
const FONTFILE_KEY = 'FontFile';
const FONTFILE3_KEY = 'FontFile3';

const stubFont: PdfFont = {
  bytesPerCode: 1,
  advance: () => 0,
  outline: () => undefined,
  unicode: () => undefined,
};

type CacheEntry = {
  readonly loaded: LoadedFont;
  readonly reporter: FontProblemReporter;
  readonly staticIssues: readonly string[];
};

export class FontCache {
  private readonly entries = new Map<PdfDictionary, CacheEntry>();

  constructor(private readonly document: CosDocument) {}

  getFont(dictionary: PdfDictionary, recorder: ProblemRecorder): LoadedFont {
    const existing = this.entries.get(dictionary);
    if (existing !== undefined) {
      existing.reporter.attach(recorder);
      for (const issue of existing.staticIssues) existing.reporter.report(issue);
      return existing.loaded;
    }
    if (this.entries.size >= MAX_CACHED_FONTS) {
      throw new PdfError(`El documento supera el tope de ${MAX_CACHED_FONTS} fuentes`);
    }
    const entry = this.createEntry(dictionary);
    entry.reporter.attach(recorder);
    for (const issue of entry.staticIssues) entry.reporter.report(issue);
    this.entries.set(dictionary, entry);
    return entry.loaded;
  }

  lookupResource(
    resources: PdfDictionary | undefined,
    name: string,
    recorder: ProblemRecorder,
  ): LoadedFont {
    if (resources === undefined) throw new PdfError('La página no tiene recursos para la fuente');
    const fontEntry = resources.entries.get('Font');
    if (fontEntry === undefined) throw new PdfError('No hay /Font en los recursos');
    const fontResources = asDictionary(this.document.resolve(fontEntry));
    if (fontResources === undefined) throw new PdfError('Se esperaba un diccionario en /Font');
    const entry = fontResources.entries.get(name);
    if (entry === undefined) throw new PdfError(`No existe la fuente /${name} en los recursos`);
    const dictionary = asDictionary(this.document.resolve(entry));
    if (dictionary === undefined) throw new PdfError(`La fuente /${name} no es un diccionario`);
    return this.getFont(dictionary, recorder);
  }

  lookupObject(object: PdfObject, recorder: ProblemRecorder): LoadedFont {
    const dictionary = asDictionary(this.document.resolve(object));
    if (dictionary === undefined) {
      throw new PdfError('La fuente del estado gráfico no es un diccionario');
    }
    return this.getFont(dictionary, recorder);
  }

  private createEntry(dictionary: PdfDictionary): CacheEntry {
    const reporter = new FontProblemReporter();
    let baseName = 'desconocida';
    try {
      const name = readName(this.document, dictionary.entries.get('BaseFont'));
      if (name !== undefined && name.length > 0) baseName = name;
      const subtype = readName(this.document, dictionary.entries.get('Subtype'));
      if (subtype === TYPE0_SUBTYPE) {
        return {
          loaded: { font: stubFont, composite: true },
          reporter,
          staticIssues: [`La fuente /${baseName} es Type0 y no está admitida`],
        };
      }
      const descriptor = readDescriptor(this.document, dictionary);
      const flags = readFlags(this.document, dictionary, descriptor);
      const symbolic = (flags & FLAG_SYMBOLIC) !== 0 && (flags & FLAG_NONSYMBOLIC) === 0;
      const parsedEncoding = parseFontEncoding(this.document, dictionary, symbolic);
      const widths = parseFontWidths(this.document, dictionary, descriptor);
      const fontFile2 = findFontFile(dictionary, descriptor, FONTFILE2_KEY);
      const fontFile = findFontFile(dictionary, descriptor, FONTFILE_KEY);
      const fontFile3 = findFontFile(dictionary, descriptor, FONTFILE3_KEY);
      const toUnicode = dictionary.entries.get('ToUnicode') ?? undefined;
      const staticIssues: string[] = [];
      let drawable = false;
      if (subtype === TYPE3_SUBTYPE) {
        staticIssues.push(`La fuente /${baseName} es Type3 y no está admitida`);
      } else if (fontFile2 !== undefined) {
        drawable = true;
      } else if (fontFile !== undefined) {
        staticIssues.push(`La fuente /${baseName} usa /FontFile y no está admitida`);
      } else if (fontFile3 !== undefined) {
        staticIssues.push(`La fuente /${baseName} usa /FontFile3 y no está admitida`);
      } else {
        staticIssues.push(
          `La fuente /${baseName} no tiene un programa TrueType incrustado (/FontFile2)`,
        );
      }
      const font = createSimpleFont({
        document: this.document,
        name: baseName,
        encoding: parsedEncoding.encoding,
        encodingNames: parsedEncoding.names,
        hasEncoding: parsedEncoding.hasEncoding,
        symbolic,
        widths,
        fontFile2: drawable ? fontFile2 : undefined,
        toUnicode,
        reporter,
      });
      return { loaded: { font, composite: false }, reporter, staticIssues };
    } catch (error) {
      if (error instanceof PdfError) {
        return {
          loaded: { font: stubFont, composite: false },
          reporter,
          staticIssues: [`No se pudo leer la fuente /${baseName}: ${error.message}`],
        };
      }
      throw error;
    }
  }
}

export function createFontCache(document: CosDocument): FontCache {
  return new FontCache(document);
}

function readName(document: CosDocument, object: PdfObject | undefined): string | undefined {
  if (object === undefined) return undefined;
  const value = document.resolve(object);
  if (value !== null && typeof value === 'object' && value.kind === 'name') return value.value;
  return undefined;
}

function readDescriptor(
  document: CosDocument,
  dictionary: PdfDictionary,
): PdfDictionary | undefined {
  const entry = dictionary.entries.get('FontDescriptor');
  if (entry === undefined) return undefined;
  return asDictionary(document.resolve(entry));
}

function readFlags(
  document: CosDocument,
  dictionary: PdfDictionary,
  descriptor: PdfDictionary | undefined,
): number {
  const descriptorFlags = readNumber(document, descriptor, 'Flags');
  if (descriptorFlags !== undefined) return descriptorFlags;
  return readNumber(document, dictionary, 'Flags') ?? 0;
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

function findFontFile(
  dictionary: PdfDictionary,
  descriptor: PdfDictionary | undefined,
  key: string,
): PdfObject | undefined {
  const fromDescriptor = descriptor?.entries.get(key);
  if (fromDescriptor !== undefined && fromDescriptor !== null) return fromDescriptor;
  const direct = dictionary.entries.get(key);
  if (direct !== undefined && direct !== null) return direct;
  return undefined;
}
