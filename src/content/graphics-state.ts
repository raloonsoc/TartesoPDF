import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { type ActiveColorSpace, BLACK_COLOR } from './color-space.ts';
import type { Color, StrokeStyle } from './draw-target.ts';
import { type FontCache, createFontCache } from './simple-font.ts';
import type { Matrix } from './matrix.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { createTextStateFields, type TextStateFields } from './text-state.ts';

export const MAX_GRAPHICS_STATE_DEPTH = 256;

const DEFAULT_LINE_WIDTH = 1;
const DEFAULT_MITER_LIMIT = 10;
const DASH_PATTERN_ITEMS = 2;
const FONT_ENTRY_ITEMS = 2;

export type LineCap = StrokeStyle['cap'];
export type LineJoin = StrokeStyle['join'];

export type GraphicsState = {
  ctm: Matrix;
  lineWidth: number;
  lineCap: LineCap;
  lineJoin: LineJoin;
  miterLimit: number;
  dashLengths: readonly number[];
  dashPhase: number;
  fillSpace: ActiveColorSpace;
  fillColor: Color;
  strokeSpace: ActiveColorSpace;
  strokeColor: Color;
} & TextStateFields;

export type GraphicsStateStack = {
  readonly saved: GraphicsState[];
  overflow: number;
};

export type RestoreResult =
  | { readonly kind: 'restored'; readonly state: GraphicsState }
  | { readonly kind: 'overflow' }
  | { readonly kind: 'empty' };

export function createGraphicsState(initialMatrix: Matrix): GraphicsState {
  return {
    ctm: initialMatrix,
    lineWidth: DEFAULT_LINE_WIDTH,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: DEFAULT_MITER_LIMIT,
    dashLengths: [],
    dashPhase: 0,
    fillSpace: 'gray',
    fillColor: BLACK_COLOR,
    strokeSpace: 'gray',
    strokeColor: BLACK_COLOR,
    ...createTextStateFields(),
  };
}

export function createGraphicsStateStack(): GraphicsStateStack {
  return { saved: [], overflow: 0 };
}

export function saveGraphicsState(stack: GraphicsStateStack, state: GraphicsState): void {
  if (stack.saved.length >= MAX_GRAPHICS_STATE_DEPTH) {
    stack.overflow += 1;
    return;
  }
  stack.saved.push({ ...state });
}

export function restoreGraphicsState(stack: GraphicsStateStack): RestoreResult {
  if (stack.overflow > 0) {
    stack.overflow -= 1;
    return { kind: 'overflow' };
  }
  const state = stack.saved.pop();
  if (state === undefined) return { kind: 'empty' };
  return { kind: 'restored', state };
}

export function strokeStyleFromState(state: GraphicsState): StrokeStyle {
  return {
    width: state.lineWidth,
    cap: state.lineCap,
    join: state.lineJoin,
    miterLimit: state.miterLimit,
    dash: { lengths: state.dashLengths, phase: state.dashPhase },
  };
}

export function applyExtGState(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: string,
  state: GraphicsState,
  recorder: ProblemRecorder,
  fonts: FontCache = createFontCache(document),
): void {
  const extGState = readExtGStateDictionary(document, resources, name);
  let lineWidth = state.lineWidth;
  let lineCap = state.lineCap;
  let lineJoin = state.lineJoin;
  let miterLimit = state.miterLimit;
  let dashLengths = state.dashLengths;
  let dashPhase = state.dashPhase;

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

  state.lineWidth = lineWidth;
  state.lineCap = lineCap;
  state.lineJoin = lineJoin;
  state.miterLimit = miterLimit;
  state.dashLengths = dashLengths;
  state.dashPhase = dashPhase;
  applyExtGStateFont(document, extGState, name, state, recorder, fonts);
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
