import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { DrawTarget } from './draw-target.ts';
import { blendModeFromName, firstBlendMode } from './extgstate.ts';
import { fillPaintFromState, strokePaintFromState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { textMayChangeState } from './text-lookahead.ts';
import type { TextObjectState } from './text-state.ts';

const MAX_SCANNED_STATES = 256;
const SCANNED_STATE_WORK = 64;
const OPAQUE_ALPHA = 1;

const transparentResources = new WeakMap<PdfDictionary, boolean>();

export function beginTextKnockout(context: InterpreterContext): void {
  const textObject = context.textObject;
  endTextKnockout(textObject, context.target);
  textObject.knockout = context.graphics.textKnockout;
  textObject.knockoutLikely =
    textObject.knockout &&
    (fillPaintFromState(context.graphics) !== undefined ||
      strokePaintFromState(context.graphics) !== undefined ||
      (declaresTransparency(context) && mayTurnTranslucent(context)));
}

export function composesSingleObjects(context: InterpreterContext): boolean {
  return context.glyphs.active.size === 0;
}

export function startTextKnockout(context: InterpreterContext, translucent: boolean): void {
  if (!composesSingleObjects(context)) return;
  const textObject = context.textObject;
  if (!textObject.knockout || textObject.knockoutStarted) return;
  if (!translucent && !textObject.knockoutLikely) return;
  textObject.knockoutStarted = true;
  context.target.beginObject?.();
}

export function endTextKnockout(textObject: TextObjectState, target: DrawTarget): void {
  if (!textObject.knockoutStarted) return;
  textObject.knockoutStarted = false;
  target.endObject?.();
}

function mayTurnTranslucent({ reader }: InterpreterContext): boolean {
  if (reader === undefined) return true;
  const { bytes, lexer } = reader;
  return textMayChangeState({ bytes, position: lexer.position });
}

function declaresTransparency(context: InterpreterContext): boolean {
  const resources = context.resources;
  if (resources === undefined) return false;
  let declared = transparentResources.get(resources);
  if (declared === undefined) {
    declared = scanExtGStates(context, resources);
    transparentResources.set(resources, declared);
  }
  return declared;
}

function scanExtGStates(context: InterpreterContext, resources: PdfDictionary): boolean {
  const { document } = context;
  try {
    const states = asDictionary(document.resolve(resources.entries.get('ExtGState') ?? null));
    if (states === undefined) return false;
    if (states.entries.size > MAX_SCANNED_STATES) return true;
    document.chargeWork(states.entries.size * SCANNED_STATE_WORK);
    for (const entry of states.entries.values()) {
      const state = asDictionary(document.resolve(entry));
      if (state !== undefined && isTransparentState(context, state)) return true;
    }
    return false;
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    return true;
  }
}

function isTransparentState(context: InterpreterContext, state: PdfDictionary): boolean {
  const read = (key: string) => context.document.resolve(state.entries.get(key) ?? null);
  for (const key of ['ca', 'CA']) {
    const alpha = read(key);
    if (typeof alpha === 'number' && alpha < OPAQUE_ALPHA) return true;
  }
  const softMask = read('SMask');
  if (softMask !== null && !isName(softMask, 'None')) return true;
  return isBlending(context, read('BM'));
}

function isBlending(context: InterpreterContext, mode: PdfObject): boolean {
  if (mode === null || typeof mode !== 'object') return false;
  if (mode.kind === 'name') return (blendModeFromName(mode.value) ?? 'normal') !== 'normal';
  if (mode.kind !== 'array') return false;
  const { document } = context;
  const recognized = firstBlendMode(document, mode.items, () =>
    document.chargeWork(SCANNED_STATE_WORK),
  );
  return recognized.mode !== undefined && recognized.mode !== 'normal';
}

function isName(value: PdfObject, expected: string): boolean {
  return (
    value !== null && typeof value === 'object' && value.kind === 'name' && value.value === expected
  );
}
