import { FontError } from '../fonts/font-error.ts';
import type { PictographFont } from '../fonts/pictographs.ts';
import type { Path } from './path.ts';
import type { FontProblemReporter } from './simple-font.ts';
import { substituteOutline } from './substitute-outline.ts';

export type PictographRequest = {
  readonly key: number;
  readonly code: number | undefined;
  readonly text: string | undefined;
  readonly advance: number | undefined;
};

export class PictographOutlines {
  private readonly problems = new Map<number, string>();

  constructor(
    private readonly font: PictographFont,
    private readonly name: string,
    private readonly reporter: FontProblemReporter,
  ) {}

  outline({ key, code, text, advance }: PictographRequest): Path | undefined {
    try {
      const found = this.font.glyphFor(code, text);
      if (found.kind === 'glyph') return substituteOutline(found.glyph, advance);
      if (found.kind === 'missing') {
        const symbol = (found.code ?? key).toString(16).toUpperCase().padStart(2, '0');
        this.fail(
          key,
          `El símbolo 0x${symbol} de la fuente /${this.name} no tiene equivalente y queda en blanco`,
        );
      }
      return undefined;
    } catch (error) {
      if (!(error instanceof FontError)) throw error;
      this.fail(key, `No se pudo leer un símbolo de la fuente /${this.name}: ${error.message}`);
      return undefined;
    }
  }

  reportAgain(key: number): void {
    const problem = this.problems.get(key);
    if (problem !== undefined) this.reporter.report(problem);
  }

  advance(code: number, text: string | undefined): number | undefined {
    const found = this.font.glyphFor(code, text);
    if (found.kind !== 'glyph') return undefined;
    const { font, glyph } = found.glyph;
    return font.advanceWidth(glyph) / font.unitsPerEm;
  }

  private fail(key: number, message: string): void {
    this.problems.set(key, message);
    this.reporter.report(message);
  }
}
