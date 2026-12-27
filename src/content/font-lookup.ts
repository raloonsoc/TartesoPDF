import type { PdfDictionary } from '../cos/objects.ts';
import { dictionaryEntry } from './annotation-values.ts';
import { namedStandardFont } from './field-fallback-fonts.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { addProblem } from './problem-report.ts';

export type ResourceOwner = readonly [PdfDictionary | undefined, 'DR' | 'Resources'];

export function findDefaultFont(
  context: InterpreterContext,
  owners: readonly ResourceOwner[],
  name: string | undefined,
): PdfDictionary {
  if (name === undefined) return namedStandardFont(undefined);
  const { document } = context;
  for (const [owner, key] of owners) {
    const fonts = dictionaryEntry(document, dictionaryEntry(document, owner, key), 'Font');
    const font = dictionaryEntry(document, fonts, name);
    if (font !== undefined) return font;
  }
  addProblem(context.recorder, `No existe la fuente /${name} de un /DA; se usa una sustituta`);
  return namedStandardFont(name);
}
