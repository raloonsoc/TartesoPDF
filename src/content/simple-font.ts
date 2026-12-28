import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { baseEncoding } from '../fonts/encodings.ts';
import { FontError } from '../fonts/font-error.ts';
import type { FontProgram } from '../fonts/font-program.ts';
import { unicodeForGlyphName } from '../fonts/glyph-names.ts';
import type { PictographFont } from '../fonts/pictographs.ts';
import { cmapSource, glyphForOutlineCode } from '../fonts/simple-outline.ts';
import {
  glyphForCode,
  glyphForIndexName,
  type SimpleEncoding,
  unicodeThroughCmap,
} from '../fonts/simple-truetype.ts';
import type { FallbackGlyph, StandardFallbackFont } from '../fonts/standard-fonts.ts';
import { type ToUnicodeMap, parseToUnicodeMap } from '../fonts/to-unicode-map.ts';
import { EmbeddedProgram } from './embedded-program.ts';
import { substituteOutline } from './substitute-outline.ts';
import { isBlankText } from './text-string.ts';
import type { ParsedWidths } from './font-widths.ts';
import type { Path } from './path.ts';
import { GlyphProblems } from './glyph-problems.ts';
import { PictographOutlines } from './pictograph-outline.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { closesCharacterMap, readProvenStream } from './proven-stream.ts';
import type { Type3Program } from './type3-font.ts';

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
  readonly type3?: Type3Program | undefined;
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

export type Substitute = {
  readonly font: StandardFallbackFont;
  readonly encodingNames: readonly (string | undefined)[] | undefined;
};

export type SimpleFontOptions = {
  readonly document: CosDocument;
  readonly name: string;
  readonly encoding: SimpleEncoding;
  readonly encodingNames: readonly (string | undefined)[] | undefined;
  readonly hasEncoding: boolean;
  readonly symbolic: boolean;
  readonly widths: ParsedWidths;
  readonly program: PdfObject | undefined;
  readonly substitute: () => Substitute | undefined;
  readonly toUnicode: PdfObject | undefined;
  readonly fallback: StandardFallbackFont | undefined;
  readonly reporter: FontProblemReporter;
  readonly type3?: Type3Program | undefined;
  readonly pictographs?: PictographFont | undefined;
};

const SIMPLE_CODE_COUNT = 256;
const WIDTH_UNITS = 1000;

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
  private readonly embedded: EmbeddedProgram<Substitute> | undefined;
  private readonly pictographs: PictographOutlines | undefined;
  private readonly problems: GlyphProblems;
  readonly type3: Type3Program | undefined;
  private toUnicodeChecked = false;
  private toUnicodeMap: ToUnicodeMap | undefined;

  constructor(private readonly options: SimpleFontOptions) {
    this.type3 = options.type3;
    this.problems = new GlyphProblems(options.reporter);
    if (options.pictographs !== undefined) {
      this.pictographs = new PictographOutlines(options.pictographs, options.name, this.problems);
    }
    if (options.program === undefined) return;
    this.embedded = new EmbeddedProgram({
      document: options.document,
      object: options.program,
      name: options.name,
      reporter: options.reporter,
      substitute: options.substitute,
    });
  }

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
    if (this.pictographs !== undefined) {
      return this.pictographs.advance(code, this.mappedText(code)) ?? widths.missingWidth;
    }
    if (this.embedded === undefined) {
      const fallback = this.options.fallback;
      if (fallback === undefined) return 0;
      return this.fallbackAdvance(code, {
        font: fallback,
        encodingNames: this.options.encodingNames,
      });
    }
    if (code >= SIMPLE_CODE_COUNT) return 0;
    const program = this.embedded.load();
    const missingWidth = this.options.widths.missingWidth;
    if (program === undefined) return missingWidth;
    if (program.kind === 'substitute') return this.fallbackAdvance(code, program.substitute);
    const glyph = this.glyphFor(program, code);
    if (glyph === 0) return 0;
    if (program.kind === 'truetype' && !program.font.hasMetrics) return missingWidth;
    return this.embedded.advance(program, glyph) ?? missingWidth;
  }

  outline(code: number, _length: number): Path | undefined {
    if (!Number.isInteger(code) || code < 0 || code >= SIMPLE_CODE_COUNT) return undefined;
    if (this.outlines.has(code)) {
      const cached = this.outlines.get(code);
      if (cached === undefined) {
        this.embedded?.reportProblems();
        this.problems.reportAgain(code);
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

  private fallbackAdvance(code: number, substitute: Substitute): number {
    const missingWidth = this.options.widths.missingWidth;
    if (code >= SIMPLE_CODE_COUNT || missingWidth > 0) return missingWidth;
    try {
      if (!this.readsOnlyToUnicode(substitute.font)) {
        return substitute.font.advanceForCode(code, substitute.encodingNames) ?? missingWidth;
      }
      const found = this.fallbackGlyph(code, substitute);
      if (found === undefined) return missingWidth;
      const units = found.font.advanceWidth(found.glyph) / found.font.unitsPerEm;
      return Math.round(units * WIDTH_UNITS) / WIDTH_UNITS;
    } catch (error) {
      if (error instanceof FontError) {
        this.reportGlyphError(code, error);
        return missingWidth;
      }
      throw error;
    }
  }

  private fallbackGlyph(code: number, substitute: Substitute): FallbackGlyph | undefined {
    const { font, encodingNames } = substitute;
    if (font.builtInEncoding !== undefined) return font.glyphForCode(code, encodingNames);
    this.ensureToUnicode();
    const text = this.toUnicodeMap?.lookup(code, 1);
    const byText = text === undefined ? undefined : font.glyphForUnicode(text);
    if (this.readsOnlyToUnicode(font)) return byText;
    if (this.lacksEncoding()) return byText ?? font.glyphForCode(code, encodingNames);
    return font.glyphForCode(code, encodingNames) ?? byText;
  }

  private readsOnlyToUnicode(font: StandardFallbackFont): boolean {
    return font.builtInEncoding === undefined && !font.knownFamily && this.lacksEncoding();
  }

  private lacksEncoding(): boolean {
    return this.options.symbolic && !this.options.hasEncoding;
  }

  private mappedText(code: number): string | undefined {
    this.ensureToUnicode();
    return this.toUnicodeMap?.lookup(code, 1);
  }

  private computeOutline(code: number): Path | undefined {
    if (this.pictographs !== undefined) {
      return this.pictographs.outline({
        key: code,
        code,
        text: this.mappedText(code),
        advance: this.options.widths.present ? this.advance(code, 1) : undefined,
      });
    }
    if (this.embedded === undefined) {
      const fallback = this.options.fallback;
      if (fallback === undefined) return undefined;
      return this.fallbackOutline(code, {
        font: fallback,
        encodingNames: this.options.encodingNames,
      });
    }
    const program = this.embedded.load();
    if (program === undefined) return undefined;
    if (program.kind === 'substitute') return this.fallbackOutline(code, program.substitute);
    const glyph = this.glyphFor(program, code);
    if (glyph === 0 && !this.showsNotdef(program, code)) return undefined;
    return this.embedded.outline(program, glyph);
  }

  private showsNotdef(program: FontProgram, code: number): boolean {
    const { widths, encoding } = this.options;
    if (program.kind !== 'truetype' || !widths.present) return false;
    const name = encoding.names?.[code];
    if ((widths.widths[code] ?? 0) <= 0 || name === '.notdef') return false;
    const named = name === undefined ? undefined : unicodeForGlyphName(name);
    const mapped = this.mappedText(code);
    if (isBlankText(named) || isBlankText(mapped)) return false;
    return (mapped ?? named) !== undefined;
  }

  private fallbackOutline(code: number, substitute: Substitute): Path | undefined {
    if (substitute.encodingNames?.[code] === '.notdef') return undefined;
    try {
      const found = this.fallbackGlyph(code, substitute);
      if (found === undefined) return undefined;
      const declared = this.options.widths.present ? this.advance(code, 1) : undefined;
      return substituteOutline(found, declared);
    } catch (error) {
      if (error instanceof FontError) {
        this.reportGlyphError(code, error);
        return undefined;
      }
      throw error;
    }
  }

  private reportGlyphError(code: number, error: FontError): void {
    this.options.reporter.report(
      `No se pudo leer el glifo ${code} de la fuente /${this.options.name}: ${error.message}`,
    );
  }

  private glyphFor(program: FontProgram, code: number): number {
    const cached = this.glyphs.get(code);
    if (cached !== undefined) return cached;
    let glyph: number;
    if (program.kind === 'truetype') {
      const { encoding } = this.options;
      glyph =
        glyphForIndexName(program.font, encoding, code, () => this.mappedText(code)) ??
        glyphForCode(program.font, encoding, code);
    } else {
      glyph = glyphForOutlineCode(
        program.font,
        program.cmaps,
        this.options.encoding,
        this.options.hasEncoding,
        code,
      );
    }
    this.glyphs.set(code, glyph);
    return glyph;
  }

  private computeUnicode(code: number): string | undefined {
    this.ensureToUnicode();
    const mapped = this.toUnicodeMap?.lookup(code, 1);
    if (mapped !== undefined) return mapped;
    const fallback = this.options.fallback;
    if (fallback !== undefined && !this.readsOnlyToUnicode(fallback)) {
      return fallback.unicodeForCode(code, this.options.encodingNames);
    }
    const names = this.options.encodingNames;
    let name = names?.[code];
    if (name === undefined && !this.options.hasEncoding) {
      const program = this.embedded?.load();
      if (program?.kind === 'substitute') {
        return program.substitute.font.unicodeForCode(code, program.substitute.encodingNames);
      }
      if (program?.kind === 'outline') name = program.font.encodingNameForCode(code);
      else if (names === undefined && !this.options.symbolic) {
        const standard = baseEncoding('StandardEncoding')[code];
        const fallbackText = standard === undefined ? undefined : unicodeForGlyphName(standard);
        return this.unicodeFromCmap(code) ?? fallbackText;
      }
    }
    const named = name === undefined || name.length === 0 ? undefined : unicodeForGlyphName(name);
    return named ?? this.unicodeFromCmap(code);
  }

  private unicodeFromCmap(code: number): string | undefined {
    const program = this.embedded?.load();
    if (program === undefined || program.kind === 'substitute') return undefined;
    const source =
      program.kind === 'truetype' ? program.font : cmapSource(program.font, program.cmaps);
    const glyph = this.glyphFor(program, code);
    return unicodeThroughCmap(source, this.options.encoding, code, glyph);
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
      const { bytes, recovered } = readProvenStream(
        this.options.document,
        value,
        closesCharacterMap,
      );
      if (recovered) {
        this.options.reporter.report(
          `El /ToUnicode de la fuente /${this.options.name} está dañado: su stream falla la comprobación`,
        );
      }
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
