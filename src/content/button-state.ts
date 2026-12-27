import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import { arrayItems, nameEntry } from './annotation-values.ts';
import { type Field, fieldEntry, fieldTextValue } from './field-attributes.ts';

export const OFF_STATE = 'Off';

const PUSHBUTTON_FLAG = 1 << 16;
const MAX_KIDS = 10_000;

export function buttonState(
  document: CosDocument,
  field: Field,
  normalStates: PdfDictionary | undefined,
): string | undefined {
  const declared = nameEntry(document, field.widget, 'AS');
  if (declared !== undefined) return declared;
  const flags = fieldEntry(document, field, 'Ff');
  if (typeof flags === 'number' && (flags & PUSHBUTTON_FLAG) !== 0) return undefined;
  const value = fieldTextValue(document, fieldEntry(document, field, 'V'));
  if (value === undefined || value === OFF_STATE) return OFF_STATE;
  if (normalStates !== undefined) return normalStates.entries.has(value) ? value : OFF_STATE;
  return isSelectedKid(document, field, value) ? value : OFF_STATE;
}

function isSelectedKid(document: CosDocument, field: Field, value: string): boolean {
  const [, parent] = field.chain;
  const kids = arrayItems(document, parent?.entries.get('Kids') ?? null) ?? [];
  if (kids.length <= 1) return true;
  const position = kids
    .slice(0, MAX_KIDS)
    .findIndex((kid) => document.resolve(kid) === field.widget);
  if (position < 0) return false;
  const options = arrayItems(document, fieldEntry(document, field, 'Opt'));
  if (options === undefined) return value === String(position);
  return fieldTextValue(document, options[position] ?? null) === value;
}
