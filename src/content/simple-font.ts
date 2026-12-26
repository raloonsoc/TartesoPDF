import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { baseEncoding } from '../fonts/encodings.ts';
import { FontError } from '../fonts/font-error.ts';
import { unicodeForGlyphName } from '../fonts/glyph-names.ts';
import { glyphForCode, type SimpleEncoding } from '../fonts/simple-truetype.ts';
import { parseTrueType, type TrueTypeFont } from '../fonts/truetype.ts';
import type { ParsedWidths } from './font-widths.ts';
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
