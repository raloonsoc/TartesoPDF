import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { BlendMode } from './draw-target.ts';
import type { FontCache } from './font-cache.ts';
import type { GraphicsState, LineCap, LineJoin } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { applyExtGStateSoftMask } from './soft-mask.ts';
import { readStateTransfer } from './transfer-function.ts';

const DASH_PATTERN_ITEMS = 2;
const FONT_ENTRY_ITEMS = 2;
const MAXIMUM_ALPHA = 1;

export function applyExtGState(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
  state: GraphicsState,
  recorder: ProblemRecorder,
  fonts: FontCache,
  context?: InterpreterContext,
): void {
  const extGState = readExtGStateDictionary(document, resources, name);
  let lineWidth = state.lineWidth;
  let lineCap = state.lineCap;
  let lineJoin = state.lineJoin;
  let miterLimit = state.miterLimit;
  let dashLengths = state.dashLengths;
  let dashPhase = state.dashPhase;
  let fillAlpha = state.fillAlpha;
  let strokeAlpha = state.strokeAlpha;
  let blendMode = state.blendMode;
  let softMask = state.softMask;

  const lw = readGStateNumber(document, extGState, 'LW', name, recorder);
  if (lw !== undefined) {
    if (lw < 0) addProblem(recorder, `Valor inválido para /LW en el estado gráfico /${name}`);
    else lineWidth = lw;
  }
  const lc = readGStateNumber(document, extGState, 'LC', name, recorder);
  if (lc !== undefined) {
    const cap = lineCapFromNumber(lc);
    if (cap === undefined) {
      addProblem(recorder, `Valor inválido para /LC en el estado gráfico /${name}`);
    } else {
      lineCap = cap;
    }
  }
  const lj = readGStateNumber(document, extGState, 'LJ', name, recorder);
  if (lj !== undefined) {
    const join = lineJoinFromNumber(lj);
    if (join === undefined) {
      addProblem(recorder, `Valor inválido para /LJ en el estado gráfico /${name}`);
    } else {
      lineJoin = join;
    }
  }
  const ml = readGStateNumber(document, extGState, 'ML', name, recorder);
  if (ml !== undefined) {
    if (ml <= 0) addProblem(recorder, `Valor inválido para /ML en el estado gráfico /${name}`);
    else miterLimit = ml;
  }
  const dash = readDashPattern(document, extGState, name, recorder);
  if (dash !== undefined) {
    dashLengths = dash.lengths;
    dashPhase = dash.phase;
  }
  const textKnockout = readTextKnockout(document, extGState, name, recorder);
  fillAlpha = readAlpha(document, extGState, 'ca', name, recorder, fillAlpha);
  strokeAlpha = readAlpha(document, extGState, 'CA', name, recorder, strokeAlpha);
  const mode = readBlendMode(document, extGState, name, recorder);
  if (mode !== undefined) blendMode = mode;
  if (context !== undefined) {
    softMask = applyExtGStateSoftMask(context, extGState, name, softMask);
  }

  const transfer = readStateTransfer(document, extGState, name, recorder);

  state.lineWidth = lineWidth;
  state.lineCap = lineCap;
  state.lineJoin = lineJoin;
  state.miterLimit = miterLimit;
  state.dashLengths = dashLengths;
  state.dashPhase = dashPhase;
  state.fillAlpha = fillAlpha;
  state.strokeAlpha = strokeAlpha;
  state.blendMode = blendMode;
  state.softMask = softMask;
  if (textKnockout !== undefined) state.textKnockout = textKnockout;
  if (transfer !== undefined) state.transfer = transfer.table;
  applyExtGStateFont(document, extGState, name, state, recorder, fonts);
}

function readTextKnockout(
  document: CosDocument,
  dictionary: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
): boolean | undefined {
  const entry = dictionary.entries.get('TK');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (typeof value === 'boolean') return value;
  addProblem(recorder, `Valor inválido para /TK en el estado gráfico /${name}`);
  return undefined;
}

function readAlpha(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  name: string,
  recorder: ProblemRecorder,
  current: number,
): number {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return current;
  const value = document.resolve(entry);
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    addProblem(recorder, `Valor inválido para /${key} en el estado gráfico /${name}`);
    return current;
  }
  if (value < 0) return 0;
  if (value > MAXIMUM_ALPHA) return MAXIMUM_ALPHA;
  return value;
}

function readBlendMode(
  document: CosDocument,
  dictionary: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
): BlendMode | undefined {
  const entry = dictionary.entries.get('BM');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value !== null && typeof value === 'object' && value.kind === 'name') {
    const mode = blendModeFromName(value.value);
    if (mode !== undefined) return mode;
    addProblem(recorder, `Modo de fusión desconocido /${value.value} en /${name}`);
    return 'normal';
  }
  if (value !== null && typeof value === 'object' && value.kind === 'array') {
    const { mode, malformed } = firstBlendMode(document, value.items);
    if (mode !== undefined) return mode;
    addProblem(
      recorder,
      malformed
        ? `Entrada inválida en /BM del estado gráfico /${name}`
        : `Ningún modo de fusión reconocido en /BM del estado gráfico /${name}`,
    );
    return 'normal';
  }
  addProblem(recorder, `Valor inválido para /BM en el estado gráfico /${name}`);
  return 'normal';
}

export function firstBlendMode(
  document: CosDocument,
  items: readonly PdfObject[],
  visit?: () => void,
): { readonly mode: BlendMode | undefined; readonly malformed: boolean } {
  let malformed = false;
  for (const item of items) {
    visit?.();
    const resolved = document.resolve(item);
    if (resolved === null || typeof resolved !== 'object' || resolved.kind !== 'name') {
      malformed = true;
      continue;
    }
    const mode = blendModeFromName(resolved.value);
    if (mode !== undefined) return { mode, malformed };
  }
  return { mode: undefined, malformed };
}

export function blendModeFromName(name: string): BlendMode | undefined {
  switch (name) {
    case 'Normal':
    case 'Compatible':
      return 'normal';
    case 'Multiply':
      return 'multiply';
    case 'Screen':
      return 'screen';
    case 'Overlay':
      return 'overlay';
    case 'Darken':
      return 'darken';
    case 'Lighten':
      return 'lighten';
    case 'ColorDodge':
      return 'color-dodge';
    case 'ColorBurn':
      return 'color-burn';
    case 'HardLight':
      return 'hard-light';
    case 'SoftLight':
      return 'soft-light';
    case 'Difference':
      return 'difference';
    case 'Exclusion':
      return 'exclusion';
    case 'Hue':
      return 'hue';
    case 'Saturation':
      return 'saturation';
    case 'Color':
      return 'color';
    case 'Luminosity':
      return 'luminosity';
    default:
      return undefined;
  }
}

function applyExtGStateFont(
  document: CosDocument,
  extGState: PdfDictionary,
  name: string,
  state: GraphicsState,
  recorder: ProblemRecorder,
  fonts: FontCache,
): void {
  const entry = extGState.entries.get('Font');
  if (entry === undefined) return;
  const value = document.resolve(entry);
  if (!isArray(value) || value.items.length !== FONT_ENTRY_ITEMS) {
    addProblem(recorder, `Valor inválido para /Font en el estado gráfico /${name}`);
    return;
  }
  const fontObject = value.items[0];
  const sizeObject = value.items[1];
  if (fontObject === undefined || sizeObject === undefined) {
    addProblem(recorder, `Valor inválido para /Font en el estado gráfico /${name}`);
    return;
  }
  const size = document.resolve(sizeObject);
  if (typeof size !== 'number' || !Number.isFinite(size)) {
    addProblem(recorder, `Valor inválido para /Font en el estado gráfico /${name}`);
    return;
  }
  try {
    const loaded = fonts.lookupObject(fontObject, recorder);
    state.font = loaded;
    state.fontSize = size;
  } catch (error) {
    if (error instanceof PdfError) {
      addProblem(
        recorder,
        `Valor inválido para /Font en el estado gráfico /${name}: ${error.message}`,
      );
      return;
    }
    throw error;
  }
}

function readExtGStateDictionary(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
): PdfDictionary {
  if (resources === undefined) throw new PdfError('La página no tiene recursos para /gs');
  const entry = resources.entries.get('ExtGState');
  if (entry === undefined) throw new PdfError('No hay /ExtGState en los recursos');
  const extGStates = asDictionary(document.resolve(entry));
  if (extGStates === undefined) throw new PdfError('Se esperaba un diccionario en /ExtGState');
  const stateEntry = extGStates.entries.get(name);
  if (stateEntry === undefined) throw new PdfError(`No existe el estado gráfico /${name}`);
  const state = asDictionary(document.resolve(stateEntry));
  if (state === undefined) throw new PdfError(`Se esperaba un diccionario en /${name}`);
  return state;
}

function readGStateNumber(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  name: string,
  recorder: ProblemRecorder,
): number | undefined {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (typeof value !== 'number') {
    addProblem(recorder, `Valor inválido para /${key} en el estado gráfico /${name}`);
    return undefined;
  }
  return value;
}

function readDashPattern(
  document: CosDocument,
  dictionary: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
): { readonly lengths: readonly number[]; readonly phase: number } | undefined {
  const entry = dictionary.entries.get('D');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (!isArray(value) || value.items.length !== DASH_PATTERN_ITEMS) {
    addProblem(recorder, `Valor inválido para /D en el estado gráfico /${name}`);
    return undefined;
  }
  const lengthsEntry = value.items[0];
  const phaseEntry = value.items[1];
  if (lengthsEntry === undefined || phaseEntry === undefined) {
    addProblem(recorder, `Valor inválido para /D en el estado gráfico /${name}`);
    return undefined;
  }
  const phase = document.resolve(phaseEntry);
  const lengthsArray = document.resolve(lengthsEntry);
  if (typeof phase !== 'number' || !isArray(lengthsArray)) {
    addProblem(recorder, `Valor inválido para /D en el estado gráfico /${name}`);
    return undefined;
  }
  const lengths: number[] = [];
  for (const item of lengthsArray.items) {
    const length = document.resolve(item);
    if (typeof length !== 'number' || length < 0) {
      addProblem(recorder, `Valor inválido para /D en el estado gráfico /${name}`);
      return undefined;
    }
    lengths.push(length);
  }
  return { lengths, phase };
}

function lineCapFromNumber(value: number): LineCap | undefined {
  switch (value) {
    case 0:
      return 'butt';
    case 1:
      return 'round';
    case 2:
      return 'square';
    default:
      return undefined;
  }
}

function lineJoinFromNumber(value: number): LineJoin | undefined {
  switch (value) {
    case 0:
      return 'miter';
    case 1:
      return 'round';
    case 2:
      return 'bevel';
    default:
      return undefined;
  }
}

function isArray(value: PdfObject): value is Extract<PdfObject, { kind: 'array' }> {
  return value !== null && typeof value === 'object' && value.kind === 'array';
}
