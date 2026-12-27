import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { arrayItems, ITEM_WORK, nameEntry } from './annotation-values.ts';
import { type Field, fieldEntry, fieldTextValue } from './field-attributes.ts';
import type { FieldCache } from './field-cache.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const OFF_STATE = 'Off';

const RADIO_FLAG = 1 << 15;
const PUSHBUTTON_FLAG = 1 << 16;
const MAX_KIDS = 10_000;
const KID_INDEX = /^\d+$/;

export type ButtonContext = {
  readonly document: CosDocument;
  readonly cache: FieldCache;
  readonly recorder: ProblemRecorder;
};

export function buttonState(
  context: ButtonContext,
  field: Field,
  normalStates: PdfDictionary | undefined,
): string | undefined {
  const { document } = context;
  const declared = nameEntry(document, field.widget, 'AS');
  if (declared !== undefined) return declared;
  const entry = fieldEntry(document, field, 'Ff');
  const flags = typeof entry === 'number' ? entry : 0;
  if ((flags & PUSHBUTTON_FLAG) !== 0) return undefined;
  const value = fieldTextValue(document, fieldEntry(document, field, 'V'));
  if (value === undefined || value === OFF_STATE) return OFF_STATE;
  if (normalStates !== undefined) return normalStates.entries.has(value) ? value : OFF_STATE;
  return isOnWidget(context, field, value, (flags & RADIO_FLAG) !== 0) ? value : OFF_STATE;
}

function isOnWidget(context: ButtonContext, field: Field, value: string, radio: boolean): boolean {
  const { document } = context;
  const [, parent] = field.chain;
  if (field.widget.entries.has('T') || parent === undefined) return true;
  const kids = arrayItems(document, parent.entries.get('Kids') ?? null) ?? [];
  if (kids.length <= 1) return true;
  if (!KID_INDEX.test(value)) {
    if (!radio) return true;
    addProblem(context.recorder, `No se puede saber qué botón de opción marca /V /${value}`);
    return false;
  }
  return kidPositions(context, kids).get(field.widget) === Number(value);
}

function kidPositions(
  context: ButtonContext,
  kids: readonly PdfObject[],
): ReadonlyMap<PdfObject, number> {
  const { document, cache, recorder } = context;
  const known = cache.kids.get(kids);
  if (known !== undefined) return known;
  const positions = new Map<PdfObject, number>();
  for (const [index, kid] of kids.slice(0, MAX_KIDS).entries()) {
    document.chargeWork(ITEM_WORK);
    try {
      positions.set(document.resolve(kid), index);
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      addProblem(recorder, `No se pudo leer un botón de /Kids: ${error.message}`);
    }
  }
  cache.kids.set(kids, positions);
  return positions;
}
