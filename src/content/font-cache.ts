import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { resolvePictographs } from '../fonts/pictographs.ts';
import { resolveStandardFallback, type StandardFallbackFont } from '../fonts/standard-fonts.ts';
import { createCompositeFont } from './composite-font.ts';
import { parseFontEncoding } from './font-encoding.ts';
import { parseFontWidths } from './font-widths.ts';
import type { ProblemRecorder } from './problem-report.ts';
import {
  createSimpleFont,
  FontProblemReporter,
  type PdfFont,
  type Substitute,
} from './simple-font.ts';
import { readType3Program } from './type3-font.ts';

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
  composite: false,
  vertical: false,
  usable: false,
  decode: () => false,
  advance: () => 0,
  verticalMetrics(_code, _length, out) {
    out.displacement = 0;
    out.originX = 0;
    out.originY = 0;
  },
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

  get size(): number {
    return this.entries.size;
  }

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
        const result = createCompositeFont({
          document: this.document,
          dictionary,
          name: baseName,
          reporter,
        });
        return {
          loaded: { font: result.font, composite: true },
          reporter,
          staticIssues: result.issues,
        };
      }
      const descriptor = readDescriptor(this.document, dictionary);
      const flags = readFlags(this.document, dictionary, descriptor);
      const symbolic = (flags & FLAG_SYMBOLIC) !== 0 && (flags & FLAG_NONSYMBOLIC) === 0;
      if (subtype === TYPE3_SUBTYPE) {
        const font = createType3Font(this.document, dictionary, descriptor, baseName, reporter);
        const staticIssues = font.type3?.drawable
          ? []
          : [`La fuente /${baseName} es Type 3 y no tiene /CharProcs`];
        return { loaded: { font, composite: false }, reporter, staticIssues };
      }
      const widths = parseFontWidths(this.document, dictionary, descriptor);
      const fontFile2 = findFontFile(dictionary, descriptor, FONTFILE2_KEY);
      const fontFile = findFontFile(dictionary, descriptor, FONTFILE_KEY);
      const fontFile3 = findFontFile(dictionary, descriptor, FONTFILE3_KEY);
      const toUnicode = dictionary.entries.get('ToUnicode') ?? undefined;
      const staticIssues: string[] = [];
      const program = fontFile2 ?? fontFile ?? fontFile3;
      const resolveFallback = () =>
        resolveStandardFallback({
          readable: dictionary.entries.has('Encoding') || toUnicode !== undefined,
          names: [baseName],
          descriptorName:
            descriptor === undefined
              ? undefined
              : readName(this.document, descriptor.entries.get('FontName')),
          flags,
          fontWeight: readNumber(this.document, descriptor, 'FontWeight'),
          italicAngle: readNumber(this.document, descriptor, 'ItalicAngle'),
          stemV: readNumber(this.document, descriptor, 'StemV'),
        });
      const substitute = (): Substitute | undefined => {
        const font = resolveFallback();
        if (font === undefined) return undefined;
        const builtIn = font.builtInEncoding !== undefined;
        const { names } = parseFontEncoding(this.document, dictionary, builtIn);
        return { font, encodingNames: names };
      };
      const pictographs =
        program === undefined
          ? resolvePictographs([
              baseName,
              descriptor === undefined
                ? undefined
                : readName(this.document, descriptor.entries.get('FontName')),
            ])
          : undefined;
      let fallback: StandardFallbackFont | undefined;
      if (program === undefined && pictographs === undefined) {
        fallback = resolveFallback();
        if (fallback === undefined) {
          staticIssues.push(
            `La fuente /${baseName} no tiene un programa de fuente incrustado (/FontFile2, /FontFile3 o /FontFile)`,
          );
        }
      }
      const encodingSymbolic =
        fallback === undefined ? symbolic : fallback.builtInEncoding !== undefined;
      const parsedEncoding = parseFontEncoding(this.document, dictionary, encodingSymbolic);
      const font = createSimpleFont({
        document: this.document,
        name: baseName,
        encoding: parsedEncoding.encoding,
        encodingNames: parsedEncoding.names,
        hasEncoding: parsedEncoding.hasEncoding,
        symbolic,
        widths,
        program,
        substitute,
        toUnicode,
        fallback,
        reporter,
        pictographs,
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

function createType3Font(
  document: CosDocument,
  dictionary: PdfDictionary,
  descriptor: PdfDictionary | undefined,
  name: string,
  reporter: FontProblemReporter,
): PdfFont {
  const parsed = parseFontEncoding(document, dictionary, true);
  const type3 = readType3Program(document, dictionary, parsed.names);
  return createSimpleFont({
    document,
    name,
    encoding: parsed.encoding,
    encodingNames: parsed.names,
    hasEncoding: parsed.hasEncoding,
    symbolic: false,
    widths: parseFontWidths(document, dictionary, descriptor, type3.matrix.a),
    program: undefined,
    substitute: () => undefined,
    toUnicode: dictionary.entries.get('ToUnicode') ?? undefined,
    fallback: undefined,
    reporter,
    type3,
  });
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
