import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { parseCff } from '../fonts/cff.ts';
import { baseEncoding } from '../fonts/encodings.ts';
import { FontError } from '../fonts/font-error.ts';
import { unicodeForGlyphName } from '../fonts/glyph-names.ts';
import type { OutlineFont } from '../fonts/outline-font.ts';
import { glyphForOutlineCode } from '../fonts/simple-outline.ts';
import { glyphForCode, type SimpleEncoding } from '../fonts/simple-truetype.ts';
import type { StandardFallbackFont } from '../fonts/standard-fonts.ts';
import { type ToUnicodeMap, parseToUnicodeMap } from '../fonts/to-unicode-map.ts';
import { type TrueTypeFont, parseTrueType } from '../fonts/truetype.ts';
import { parseType1 } from '../fonts/type1.ts';
import type { ParsedWidths } from './font-widths.ts';
import type { Path } from './path.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export type DecodedCode = {
  code: number;
  length: number;
};

export type VerticalMetrics = {
  displacement: number;
  originX: number;
  originY: number;
};

export type PdfFont = {
  readonly composite: boolean;
  readonly vertical: boolean;
  readonly usable: boolean;
  decode(bytes: Uint8Array, offset: number, end: number, out: DecodedCode): boolean;
  advance(code: number, length: number): number;
  verticalMetrics(code: number, length: number, out: VerticalMetrics): void;
  outline(code: number, length: number): Path | undefined;
  unicode(code: number, length: number): string | undefined;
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
  readonly fontFile3?: PdfObject | undefined;
  readonly fontFile?: PdfObject | undefined;
  readonly toUnicode: PdfObject | undefined;
  readonly fallback: StandardFallbackFont | undefined;
  readonly reporter: FontProblemReporter;
};

type LoadedProgram =
  | { readonly kind: 'truetype'; readonly font: TrueTypeFont }
  | { readonly kind: 'outline'; readonly font: OutlineFont };

const SIMPLE_CODE_COUNT = 256;

export function createSimpleFont(options: SimpleFontOptions): PdfFont {
  return new SimpleFont(options);
}

class SimpleFont implements PdfFont {
  readonly composite = false;
  readonly vertical = false;
  readonly usable = true;
  private readonly outlines = new Map<number, Path | undefined>();
  private readonly unicodeCache = new Map<number, string | undefined>();
  private readonly glyphs = new Map<number, number>();
  private programChecked = false;
  private program: LoadedProgram | undefined;
  private programIssue: string | undefined;
  private toUnicodeChecked = false;
  private toUnicodeMap: ToUnicodeMap | undefined;

  constructor(private readonly options: SimpleFontOptions) {}

  decode(bytes: Uint8Array, offset: number, end: number, out: DecodedCode): boolean {
    if (!Number.isInteger(offset) || !Number.isInteger(end)) return false;
    if (offset < 0 || offset >= end || end > bytes.length) return false;
    out.code = bytes[offset] ?? 0;
    out.length = 1;
    return true;
  }

  verticalMetrics(_code: number, _length: number, out: VerticalMetrics): void {
    out.displacement = 0;
    out.originX = 0;
    out.originY = 0;
  }

  advance(code: number, _length: number): number {
    if (!Number.isInteger(code) || code < 0) return 0;
    const widths = this.options.widths;
    if (widths.present) {
      if (code < SIMPLE_CODE_COUNT) return widths.widths[code] ?? widths.missingWidth;
      return widths.missingWidth;
    }
    const fallback = this.options.fallback;
    if (fallback !== undefined) {
      if (code >= SIMPLE_CODE_COUNT) return widths.missingWidth;
      if (widths.missingWidth > 0) return widths.missingWidth;
      try {
        return fallback.advanceForCode(code, this.options.encodingNames) ?? widths.missingWidth;
      } catch (error) {
        if (error instanceof FontError) {
          this.reportGlyphError(code, error);
          return widths.missingWidth;
        }
        throw error;
      }
    }
    if (code >= SIMPLE_CODE_COUNT) return 0;
    const program = this.ensureProgram();
    if (program === undefined) return 0;
    const glyph = this.glyphFor(program, code);
    if (glyph === 0) return 0;
    try {
      const advance = program.font.advanceWidth(glyph);
      return advance / program.font.unitsPerEm;
    } catch (error) {
      if (error instanceof FontError) {
        this.reportGlyphError(code, error);
        return 0;
      }
      throw error;
    }
  }

  outline(code: number, _length: number): Path | undefined {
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

  unicode(code: number, _length: number): string | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= SIMPLE_CODE_COUNT) return undefined;
    if (this.unicodeCache.has(code)) return this.unicodeCache.get(code);
    const value = this.computeUnicode(code);
    this.unicodeCache.set(code, value);
    return value;
  }

  private hasProgram(): boolean {
    return (
      this.options.fontFile2 !== undefined ||
      this.options.fontFile !== undefined ||
      this.options.fontFile3 !== undefined
    );
  }

  private computeOutline(code: number): Path | undefined {
    if (!this.hasProgram()) return this.computeFallbackOutline(code);
    const program = this.ensureProgram();
    if (program === undefined) return undefined;
    const glyph = this.glyphFor(program, code);
    if (glyph === 0) return undefined;
    try {
      return this.scaleOutline(program.font.unitsPerEm, program.font.outline(glyph));
    } catch (error) {
      if (error instanceof FontError) {
        this.reportGlyphError(code, error);
        return undefined;
      }
      throw error;
    }
  }

  private computeFallbackOutline(code: number): Path | undefined {
    const fallback = this.options.fallback;
    if (fallback === undefined) return undefined;
    try {
      const found = fallback.glyphForCode(code, this.options.encodingNames);
      if (found === undefined) return undefined;
      return this.scaleOutline(found.font.unitsPerEm, found.font.outline(found.glyph));
    } catch (error) {
      if (error instanceof FontError) {
        this.reportGlyphError(code, error);
        return undefined;
      }
      throw error;
    }
  }

  private scaleOutline(
    unitsPerEm: number,
    outline: { readonly verbs: Uint8Array; readonly points: Float64Array },
  ): Path | undefined {
    if (outline.verbs.length === 0) return undefined;
    const scale = 1 / unitsPerEm;
    const points = new Float64Array(outline.points.length);
    for (let index = 0; index < outline.points.length; index++) {
      points[index] = (outline.points[index] ?? 0) * scale;
    }
    return { verbs: outline.verbs, points };
  }

  private reportGlyphError(code: number, error: FontError): void {
    this.options.reporter.report(
      `No se pudo leer el glifo ${code} de la fuente /${this.options.name}: ${error.message}`,
    );
  }

  private glyphFor(program: LoadedProgram, code: number): number {
    const cached = this.glyphs.get(code);
    if (cached !== undefined) return cached;
    let glyph: number;
    if (program.kind === 'truetype') {
      glyph = glyphForCode(program.font, this.options.encoding, code);
    } else {
      glyph = glyphForOutlineCode(
        program.font,
        this.options.encoding,
        this.options.hasEncoding,
        code,
      );
    }
    this.glyphs.set(code, glyph);
    return glyph;
  }

  private ensureProgram(): LoadedProgram | undefined {
    if (!this.programChecked) {
      this.programChecked = true;
      try {
        if (this.options.fontFile2 !== undefined) {
          const bytes = this.readProgram(this.options.fontFile2);
          this.program = { kind: 'truetype', font: parseTrueType(bytes) };
        } else if (this.options.fontFile !== undefined) {
          const bytes = this.readProgram(this.options.fontFile);
          this.program = { kind: 'outline', font: parseType1(bytes) };
        } else if (this.options.fontFile3 !== undefined) {
          const bytes = this.readProgram(this.options.fontFile3);
          this.program = { kind: 'outline', font: parseCff(bytes) };
        }
      } catch (error) {
        if (error instanceof FontError || error instanceof PdfError) {
          this.programIssue = `No se pudo leer el programa de la fuente /${this.options.name}: ${error.message}`;
        } else {
          this.programChecked = false;
          throw error;
        }
      }
    }
    if (this.programIssue !== undefined) this.options.reporter.report(this.programIssue);
    return this.program;
  }

  private readProgram(object: PdfObject): Uint8Array {
    const stream = this.options.document.resolve(object);
    if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
      throw new FontError('El programa de fuente incrustado no es un stream');
    }
    return this.options.document.readRetainedStream(stream);
  }

  private computeUnicode(code: number): string | undefined {
    this.ensureToUnicode();
    const mapped = this.toUnicodeMap?.lookup(code, 1);
    if (mapped !== undefined) return mapped;
    const fallback = this.options.fallback;
    if (fallback !== undefined) return fallback.unicodeForCode(code, this.options.encodingNames);
    const names = this.options.encodingNames;
    let name = names?.[code];
    if (name === undefined) {
      const outlineProgram =
        this.options.fontFile !== undefined || this.options.fontFile3 !== undefined;
      if (!this.options.hasEncoding && outlineProgram) {
        const program = this.ensureProgram();
        if (program?.kind === 'outline') name = program.font.encodingNameForCode(code);
        else if (program === undefined && !this.options.symbolic) {
          name = baseEncoding('StandardEncoding')[code];
        }
      } else if (names === undefined && !this.options.hasEncoding && !this.options.symbolic) {
        name = baseEncoding('StandardEncoding')[code];
      }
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
      const bytes = this.options.document.readRetainedStream(value);
      const result = parseToUnicodeMap(bytes);
      this.toUnicodeMap = result.map;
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
        this.toUnicodeChecked = false;
        throw error;
      }
    }
  }
}
