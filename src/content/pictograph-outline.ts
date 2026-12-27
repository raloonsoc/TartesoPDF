import { FontError } from '../fonts/font-error.ts';
import type { PictographFont } from '../fonts/pictographs.ts';
import type { GlyphProblems } from './glyph-problems.ts';
import type { Path } from './path.ts';

import { substituteOutline } from './substitute-outline.ts';

export type PictographRequest = {
  readonly key: number;
  readonly code: number | undefined;
  readonly text: string | undefined;
  readonly advance: number | undefined;
};

export class PictographOutlines {
  constructor(
    private readonly font: PictographFont,
    private readonly name: string,
    private readonly problems: GlyphProblems,
  ) {}

  outline({ key, code, text, advance }: PictographRequest): Path | undefined {
    try {
      const found = this.font.glyphFor(code, text);
      if (found.kind === 'glyph') return substituteOutline(found.glyph, advance);
      if (found.kind === 'missing') {
        const symbol = (found.code ?? key).toString(16).toUpperCase().padStart(2, '0');
        this.problems.fail(
          key,
          `El símbolo 0x${symbol} de la fuente /${this.name} no tiene equivalente y queda en blanco`,
        );
      }
      return undefined;
    } catch (error) {
      if (!(error instanceof FontError)) throw error;
      this.problems.fail(
        key,
        `No se pudo leer un símbolo de la fuente /${this.name}: ${error.message}`,
      );
      return undefined;
    }
  }

  advance(code: number, text: string | undefined): number | undefined {
    const found = this.font.glyphFor(code, text);
    const shown =
      found.kind === 'blank' ? found.spacing : found.kind === 'glyph' ? found.glyph : undefined;
    if (shown === undefined) return undefined;
    const { font, glyph } = shown;
    return font.advanceWidth(glyph) / font.unitsPerEm;
  }
}
