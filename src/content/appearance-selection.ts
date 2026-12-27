import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { dictionaryEntry, nameEntry } from './annotation-values.ts';
import type { Placement } from './annotation-placement.ts';
import { buttonState, OFF_STATE } from './button-state.ts';
import { type Field, fieldEntry, type FormSettings, readField } from './field-attributes.ts';
import type { FieldCache } from './field-cache.ts';
import type { GenerationBudget } from './generated-appearance.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { generateMarkupAppearance, type PlacedAppearance } from './markup-appearance.ts';
import { addProblem } from './problem-report.ts';
import { generateWidgetAppearance } from './widget-appearance.ts';

export type AppearancePass = {
  readonly settings: FormSettings;
  readonly budget: GenerationBudget;
  readonly cache: FieldCache;
};

type Normal = {
  readonly stream: PdfStream | undefined;
  readonly states: PdfDictionary | undefined;
};

export function selectAppearance(
  context: InterpreterContext,
  annotation: PdfDictionary,
  rectangle: () => Placement,
  pass: AppearancePass,
): PlacedAppearance | undefined {
  const { document } = context;
  const normal = readNormal(context, annotation);
  const declared =
    normal.stream ?? stateStream(context, normal, declaredState(context, annotation));
  if (nameEntry(document, annotation, 'Subtype') !== 'Widget') {
    if (declared !== undefined) return placed(declared);
    const form = pass.settings.dictionary;
    return generateMarkupAppearance(context, { annotation, form, budget: pass.budget });
  }
  const field = readField(document, annotation, pass.settings);
  let existing = declared;
  try {
    const kind = fieldKind(context, field);
    let state: string | undefined;
    if (kind === 'Btn' && normal.stream === undefined) {
      const button = { document, cache: pass.cache, recorder: context.recorder };
      state = buttonState(button, field, normal.states);
      existing = stateStream(context, normal, state);
    }
    if (!needsGeneration(context, field, kind, existing, state, normal)) return placed(existing);
    const generated = generateWidgetAppearance(context, {
      field,
      rectangle: rectangle(),
      state,
      existing,
      budget: pass.budget,
      cache: pass.cache,
    });
    return placed(generated ?? existing);
  } catch (error) {
    if (!(error instanceof PdfError) || existing === undefined) throw error;
    addProblem(context.recorder, `No se pudo rehacer la apariencia de un campo: ${error.message}`);
    return placed(existing);
  }
}

function placed(stream: PdfStream | undefined): PlacedAppearance | undefined {
  return stream === undefined ? undefined : { stream, rectangle: undefined, composite: undefined };
}

function fieldKind(context: InterpreterContext, field: Field): string {
  const type = fieldEntry(context.document, field, 'FT');
  return type !== null && typeof type === 'object' && type.kind === 'name' ? type.value : '';
}

function needsGeneration(
  context: InterpreterContext,
  field: Field,
  kind: string,
  existing: PdfStream | undefined,
  state: string | undefined,
  normal: Normal,
): boolean {
  if (kind === 'Tx' || kind === 'Ch') {
    if (existing === undefined) return true;
    return field.settings.needAppearances && fieldEntry(context.document, field, 'V') !== null;
  }
  return existing === undefined && !(state === OFF_STATE && normal.states !== undefined);
}

function declaredState(context: InterpreterContext, annotation: PdfDictionary): string | undefined {
  return nameEntry(context.document, annotation, 'AS');
}

function readNormal(context: InterpreterContext, annotation: PdfDictionary): Normal {
  const { document } = context;
  const appearances = dictionaryEntry(document, annotation, 'AP');
  const normal = document.resolve(appearances?.entries.get('N') ?? null);
  if (normal === null || typeof normal !== 'object') {
    return { stream: undefined, states: undefined };
  }
  if (normal.kind === 'stream') return { stream: normal, states: undefined };
  const states = normal.kind === 'dictionary' ? normal : undefined;
  return { stream: undefined, states };
}

function stateStream(
  context: InterpreterContext,
  normal: Normal,
  state: string | undefined,
): PdfStream | undefined {
  if (state === undefined) return undefined;
  const selected = context.document.resolve(normal.states?.entries.get(state) ?? null);
  return selected !== null && typeof selected === 'object' && selected.kind === 'stream'
    ? selected
    : undefined;
}
