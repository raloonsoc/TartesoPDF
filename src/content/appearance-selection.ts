import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { dictionaryEntry, nameEntry } from './annotation-values.ts';
import type { Placement } from './annotation-placement.ts';
import { buttonState, OFF_STATE } from './button-state.ts';
import { type Field, fieldEntry, type FormSettings, readField } from './field-attributes.ts';
import type { GenerationBudget } from './generated-appearance.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { generateMarkupAppearance, type PlacedAppearance } from './markup-appearance.ts';
import { addProblem } from './problem-report.ts';
import { generateWidgetAppearance } from './widget-appearance.ts';

export type AppearancePass = {
  readonly settings: FormSettings;
  readonly budget: GenerationBudget;
};

type Existing = { readonly stream: PdfStream | undefined; readonly state: string | undefined };

export function selectAppearance(
  context: InterpreterContext,
  annotation: PdfDictionary,
  rectangle: () => Placement,
  pass: AppearancePass,
): PlacedAppearance | undefined {
  const { document } = context;
  if (nameEntry(document, annotation, 'Subtype') !== 'Widget') {
    const { stream } = readAppearance(context, annotation, undefined);
    if (stream !== undefined) return placed(stream);
    const form = pass.settings.dictionary;
    return generateMarkupAppearance(context, { annotation, form, budget: pass.budget });
  }
  const field = readField(document, annotation, pass.settings);
  const existing = readAppearance(context, annotation, field);
  if (!needsGeneration(context, field, existing)) return placed(existing.stream);
  try {
    const generated = generateWidgetAppearance(context, {
      field,
      rectangle: rectangle(),
      state: existing.state,
      existing: existing.stream,
      budget: pass.budget,
    });
    return placed(generated ?? existing.stream);
  } catch (error) {
    if (!(error instanceof PdfError) || existing.stream === undefined) throw error;
    addProblem(context.recorder, `No se pudo rehacer la apariencia de un campo: ${error.message}`);
    return placed(existing.stream);
  }
}

function placed(stream: PdfStream | undefined): PlacedAppearance | undefined {
  return stream === undefined ? undefined : { stream, rectangle: undefined };
}

function needsGeneration(context: InterpreterContext, field: Field, existing: Existing): boolean {
  const { document } = context;
  const type = fieldEntry(document, field, 'FT');
  const kind = type !== null && typeof type === 'object' && type.kind === 'name' ? type.value : '';
  if (kind === 'Tx' || kind === 'Ch') {
    if (existing.stream === undefined) return true;
    return field.settings.needAppearances && fieldEntry(document, field, 'V') !== null;
  }
  return (
    existing.stream === undefined && !(existing.state === OFF_STATE && hasStates(context, field))
  );
}

function hasStates(context: InterpreterContext, field: Field): boolean {
  return normalStates(context, field.widget) !== undefined;
}

function normalStates(
  context: InterpreterContext,
  annotation: PdfDictionary,
): PdfDictionary | undefined {
  const appearances = dictionaryEntry(context.document, annotation, 'AP');
  return dictionaryEntry(context.document, appearances, 'N');
}

function readAppearance(
  context: InterpreterContext,
  annotation: PdfDictionary,
  field: Field | undefined,
): Existing {
  const { document } = context;
  const appearances = dictionaryEntry(document, annotation, 'AP');
  const normal = document.resolve(appearances?.entries.get('N') ?? null);
  const states =
    normal !== null && typeof normal === 'object' && normal.kind === 'dictionary'
      ? normal
      : undefined;
  const state =
    field === undefined
      ? nameEntry(document, annotation, 'AS')
      : buttonState(document, field, states);
  if (normal !== null && typeof normal === 'object' && normal.kind === 'stream') {
    return { stream: normal, state };
  }
  if (states === undefined || state === undefined) return { stream: undefined, state };
  const selected = document.resolve(states.entries.get(state) ?? null);
  const stream =
    selected !== null && typeof selected === 'object' && selected.kind === 'stream'
      ? selected
      : undefined;
  return { stream, state };
}
