import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { FontError } from '../fonts/font-error.ts';
import { type FontProgram, parseFontProgram } from '../fonts/font-program.ts';
import type { Outline } from '../fonts/outline.ts';
import type { Path } from './path.ts';
import type { FontProblemReporter } from './simple-font.ts';

export type EmbeddedProgramOptions<Substitute> = {
  readonly document: CosDocument;
  readonly object: PdfObject;
  readonly name: string;
  readonly reporter: FontProblemReporter;
  readonly substitute: () => Substitute | undefined;
};

export type LoadedProgram<Substitute> =
  FontProgram | { readonly kind: 'substitute'; readonly substitute: Substitute } | undefined;

export function scaleOutline(unitsPerEm: number, outline: Outline): Path | undefined {
  if (outline.verbs.length === 0) return undefined;
  const scale = 1 / unitsPerEm;
  const points = new Float64Array(outline.points.length);
  for (let index = 0; index < outline.points.length; index++) {
    points[index] = (outline.points[index] ?? 0) * scale;
  }
  return { verbs: outline.verbs, points };
}

export class EmbeddedProgram<Substitute> {
  private checked = false;
  private loaded: LoadedProgram<Substitute>;
  private programIssue: string | undefined;
  private glyphIssue: string | undefined;
  private readonly brokenGlyphs = new Set<number>();
  private readonly advances = new Map<number, number | undefined>();

  constructor(private readonly options: EmbeddedProgramOptions<Substitute>) {}

  load(): LoadedProgram<Substitute> {
    if (!this.checked) {
      this.checked = true;
      this.loaded = this.read();
    }
    if (this.programIssue !== undefined) this.options.reporter.report(this.programIssue);
    return this.loaded;
  }

  reportProblems(): void {
    if (this.programIssue !== undefined) this.options.reporter.report(this.programIssue);
    if (this.glyphIssue !== undefined) this.options.reporter.report(this.glyphIssue);
  }

  outline(program: FontProgram, glyph: number): Path | undefined {
    return this.readGlyph(glyph, () =>
      scaleOutline(program.font.unitsPerEm, program.font.outline(glyph)),
    );
  }

  advance(program: FontProgram, glyph: number): number | undefined {
    if (this.advances.has(glyph)) return this.advances.get(glyph);
    const advance = this.readGlyph(
      glyph,
      () => program.font.advanceWidth(glyph) / program.font.unitsPerEm,
    );
    this.advances.set(glyph, advance);
    return advance;
  }

  private readGlyph<Value>(glyph: number, read: () => Value): Value | undefined {
    if (this.brokenGlyphs.has(glyph)) {
      this.reportProblems();
      return undefined;
    }
    try {
      return read();
    } catch (error) {
      if (!(error instanceof FontError)) throw error;
      this.brokenGlyphs.add(glyph);
      this.glyphIssue ??= `La fuente /${this.options.name} tiene glifos ilegibles que se omiten (el primero, el ${glyph}: ${error.message})`;
      this.options.reporter.report(this.glyphIssue);
      return undefined;
    }
  }

  private read(): LoadedProgram<Substitute> {
    const { document, object, name } = this.options;
    try {
      const stream = document.resolve(object);
      if (stream === null || typeof stream !== 'object' || stream.kind !== 'stream') {
        throw new FontError('El programa de fuente incrustado no es un stream');
      }
      const program = parseFontProgram(document.readStream(stream));
      const damage = program.kind === 'outline' ? program.font.damage[0] : undefined;
      if (damage !== undefined) {
        this.programIssue = `El programa de la fuente /${name} está dañado: ${damage}`;
      }
      return program;
    } catch (error) {
      if (!(error instanceof FontError || error instanceof PdfError)) throw error;
      const substitute = this.options.substitute();
      const outcome = substitute === undefined ? '' : '; se usa una fuente sustituta';
      this.programIssue = `No se pudo leer el programa de la fuente /${name}: ${error.message}${outcome}`;
      return substitute === undefined ? undefined : { kind: 'substitute', substitute };
    }
  }
}
