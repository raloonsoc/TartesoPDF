import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { dictionaryEntry, resolveEntry } from './annotation-values.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { decodeTextString } from './text-string.ts';

const MAX_FIELD_DEPTH = 32;
export const MAX_FIELD_CHARACTERS = 32_768;

const MAX_VALUE_BYTES = MAX_FIELD_CHARACTERS * 4;
const VALUE_BYTE_WORK = 8;

export type FormSettings = {
  readonly dictionary: PdfDictionary | undefined;
  readonly needAppearances: boolean;
};

export type Field = {
  readonly widget: PdfDictionary;
  readonly chain: readonly PdfDictionary[];
  readonly settings: FormSettings;
};

export function readFormSettings(document: CosDocument, recorder: ProblemRecorder): FormSettings {
  try {
    const catalog = dictionaryEntry(document, document.trailer, 'Root');
    const dictionary = dictionaryEntry(document, catalog, 'AcroForm');
    const needAppearances = resolveEntry(document, dictionary, 'NeedAppearances') === true;
    return { dictionary, needAppearances };
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(recorder, `No se pudo leer /AcroForm: ${error.message}`);
    return { dictionary: undefined, needAppearances: false };
  }
}

export function readField(
  document: CosDocument,
  widget: PdfDictionary,
  settings: FormSettings,
): Field {
  const chain: PdfDictionary[] = [widget];
  const visited = new Set<PdfDictionary>(chain);
  let current = widget;
  while (chain.length < MAX_FIELD_DEPTH) {
    const parent = asDictionary(resolveEntry(document, current, 'Parent'));
    if (parent === undefined || visited.has(parent)) break;
    visited.add(parent);
    chain.push(parent);
    current = parent;
  }
  return { widget, chain, settings };
}

export function fieldEntry(document: CosDocument, field: Field, key: string): PdfObject {
  for (const dictionary of field.chain) {
    const value = resolveEntry(document, dictionary, key);
    if (value !== null) return value;
  }
  return null;
}

export function fieldNumber(document: CosDocument, field: Field, key: string): number | undefined {
  const value = fieldEntry(document, field, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function fieldTextValue(document: CosDocument, value: PdfObject): string | undefined {
  const resolved = document.resolve(value);
  if (resolved === null || typeof resolved !== 'object') return undefined;
  if (resolved.kind === 'name') {
    document.chargeWork(resolved.value.length * VALUE_BYTE_WORK);
    return resolved.value;
  }
  if (resolved.kind === 'string') {
    return decodeCharged(document, resolved.bytes.subarray(0, MAX_VALUE_BYTES));
  }
  if (resolved.kind !== 'stream') return undefined;
  return decodeCharged(document, document.readStream(resolved, MAX_VALUE_BYTES));
}

function decodeCharged(document: CosDocument, bytes: Uint8Array): string {
  document.chargeWork(bytes.length * VALUE_BYTE_WORK);
  return decodeTextString(bytes);
}
