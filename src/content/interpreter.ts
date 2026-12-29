import { BudgetExhaustedError, type BudgetResource, PageBudget } from '../cos/budget.ts';
import { DEVICE_RGB, MAX_COLOR_COMPONENTS } from './color-space.ts';
import type { CosDocument } from '../cos/document.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { PdfStream } from '../cos/objects.ts';
import type { Page } from '../cos/page-tree.ts';
import { drawAnnotations, readAnnotations } from './annotations.ts';
import { COLOR_HANDLERS } from './color-operators.ts';
import {
  type PageContent,
  readPageContent,
  limitContent,
  MAX_STREAMED_CONTENT_BYTES,
  type StreamedBytes,
} from './content-stream.ts';
import { applyInitialColorSpace } from './default-color-spaces.ts';
import type { DrawTarget, Color } from './draw-target.ts';
import { type FontCache, createFontCache } from './font-cache.ts';
import { createBBoxPath } from './form-geometry.ts';
import { createGraphicsState, createGraphicsStateStack } from './graphics-state.ts';
import { createPageImageState } from './image-cache.ts';
import { IMAGE_HANDLERS, inlineColorComponents } from './image-operators.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { createMarkedContent, MARKED_CONTENT_HANDLERS } from './marked-content.ts';
import type { Matrix } from './matrix.ts';
import { runNestedContent } from './nested-content.ts';
import {
  createOperatorBudget,
  readChunkedOperators,
  readContentOperators,
} from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { createOptionalContent } from './optional-content.ts';
import { PATH_HANDLERS } from './path-operators.ts';
import { runInPageScope, runWithCmykConversion } from './page-scope.ts';
import { createPathState } from './path-builder.ts';
import {
  createPatternState,
  MAX_PATTERN_DEPTH,
  MAX_PATTERN_STREAM_BYTES,
  MAX_PATTERN_TOTAL_BYTES,
  type TilingPattern,
} from './pattern.ts';
import { addProblem, createProblemRecorder } from './problem-report.ts';
import { SHADING_HANDLERS } from './shading-operators.ts';
import { STATE_HANDLERS } from './state-operators.ts';
import { TEXT_HANDLERS } from './text-operators.ts';
import { MAX_GLYPHS_PER_PAGE } from './text-show.ts';
import { endTextKnockout } from './text-knockout.ts';
import { createTextObjectState } from './text-state.ts';
import { createGlyphState, GLYPH_HANDLERS } from './type3-glyphs.ts';

export type PageCompletion =
  { readonly kind: 'complete' } | { readonly kind: 'partial'; readonly exhausted: BudgetResource };

export type ContentReport = {
  readonly problems: readonly string[];
  readonly problemCount: number;
  readonly completion: PageCompletion;
};

export type InterpretOptions = {
  readonly drawImages?: boolean;
  readonly budget?: PageBudget;
  readonly maxGlyphs?: number;
  readonly maxStreamedBytes?: number;
  readonly shouldStop?: () => boolean;
};

const PATTERN_WORK = 1024;
const NO_OPERANDS: readonly Operand[] = [];

const IGNORED_OPERATORS: readonly string[] = ['MP', 'DP'];

export function interpretPage(
  document: CosDocument,
  page: Page,
  initialMatrix: Matrix,
  target: DrawTarget,
  fonts?: FontCache,
  options?: InterpretOptions,
): ContentReport {
  const recorder = createProblemRecorder();
  const budget = options?.budget ?? new PageBudget();
  const operatorBudget = createOperatorBudget(undefined, budget.chargeWork, options?.shouldStop);
  const formState = {
    active: new Set<PdfStream>(),
    failed: new Set<PdfStream>(),
    streamBytes: new Map<PdfStream, Uint8Array>(),
    chunked: new Set<PdfStream>(),
    looks: [],
    drawn: new Set<PdfStream>(),
    repeatedBytes: 0,
    bytes: 0,
  };
  const context: InterpreterContext = {
    document,
    page,
    target,
    recorder,
    stack: createGraphicsStateStack(),
    path: createPathState(recorder),
    numbers: new Float64Array(MAX_COLOR_COMPONENTS),
    fonts: fonts ?? createFontCache(document),
    textObject: createTextObjectState(),
    imageState: createPageImageState(),
    drawImages: options?.drawImages !== false,
    marked: createMarkedContent(),
    optionalContent: createOptionalContent(),
    glyphs: createGlyphState(),
    operatorBudget,
    formState,
    patternState: createPatternState(),
    graphics: createGraphicsState(initialMatrix),
    resources: page.resources,
    bxDepth: 0,
    colorLocked: false,
    retainsInlineImages: false,
    maxGlyphs: options?.maxGlyphs ?? MAX_GLYPHS_PER_PAGE,
    streamed: streamedBytes(options?.maxStreamedBytes),
    lockedColorProblemReported: false,
    interpretContent: () => {},
    interpretChunked: () => {},
    runOperator: () => {},
    reader: undefined,
  };
  attachExecutors(context);
  let completion: PageCompletion = { kind: 'complete' };
  const interpret = (): void => {
    try {
      interpretPageContent(context, initialMatrix);
    } catch (error) {
      if (!(error instanceof BudgetExhaustedError)) throw error;
      addProblem(recorder, error.message);
      completion = { kind: 'partial', exhausted: error.resource };
    }
  };
  const report = (message: string): void => addProblem(recorder, message);
  runInPageScope(document, report, () => document.withPageBudget(budget, interpret, report));
  return { problems: recorder.problems, problemCount: recorder.problemCount, completion };
}

function interpretPageContent(context: InterpreterContext, pageMatrix: Matrix): void {
  const content = readPageContent(context.document, context.page, context.recorder);
  applyInitialColorSpace(context.document, context.resources, context.graphics);
  const annotations = readAnnotations(context);
  if (annotations.length === 0) {
    try {
      runPageContent(context, content);
    } finally {
      endTextKnockout(context.textObject, context.target);
    }
    return;
  }
  runNestedContent(context, { graphics: context.graphics, resources: context.resources }, () => {
    runPageContent(context, content);
  });
  if (context.operatorBudget.stop?.() === true) return;
  drawAnnotations(context, annotations, pageMatrix);
}

function runPageContent(context: InterpreterContext, content: PageContent): void {
  if (content.kind === 'bytes') {
    context.interpretContent(content.bytes);
    return;
  }
  try {
    context.interpretChunked(content.source);
  } finally {
    content.source.close();
  }
}

function streamedBytes(limit = MAX_STREAMED_CONTENT_BYTES): StreamedBytes {
  return { limit, remaining: limit };
}

function attachExecutors(context: InterpreterContext): void {
  context.runOperator = (operator, operands, tokenizer) => {
    context.reader = tokenizer;
    dispatch(context, operator, operands);
  };
  context.interpretContent = (contentBytes) => {
    readContentOperators(
      contentBytes,
      context.recorder,
      context.runOperator,
      context.operatorBudget,
      (colorSpace) => inlineColorComponents(context, colorSpace),
    );
  };
  context.interpretChunked = (source) => {
    readChunkedOperators({
      source: limitContent(source, context.streamed, context.recorder),
      recorder: context.recorder,
      consume: context.runOperator,
      budget: context.operatorBudget,
      inlineComponents: (colorSpace) => inlineColorComponents(context, colorSpace),
      sink: {
        path: context.path,
        paint: (operator) => context.runOperator(operator, NO_OPERANDS),
      },
    });
  };
}

function dispatch(
  context: InterpreterContext,
  operator: string,
  operands: readonly Operand[],
): void {
  const handler = HANDLERS.get(operator);
  if (handler === undefined) {
    if (context.bxDepth === 0) addProblem(context.recorder, `Operador desconocido: ${operator}`);
    return;
  }
  try {
    handler(context, operands, operator);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
  }
}

function createHandlers(): ReadonlyMap<string, OperatorHandler> {
  const handlers = new Map<string, OperatorHandler>();
  for (const entry of STATE_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of PATH_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of COLOR_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of SHADING_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of TEXT_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of IMAGE_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of MARKED_CONTENT_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of GLYPH_HANDLERS) handlers.set(entry[0], entry[1]);
  const ignored: OperatorHandler = () => {};
  for (const name of IGNORED_OPERATORS) handlers.set(name, ignored);
  handlers.set('BX', opBeginCompatibility);
  handlers.set('EX', opEndCompatibility);
  return handlers;
}

const HANDLERS = createHandlers();

function opBeginCompatibility(context: InterpreterContext): void {
  context.bxDepth += 1;
}

function opEndCompatibility(context: InterpreterContext): void {
  if (context.bxDepth > 0) context.bxDepth -= 1;
}

export function interpretTilingPattern(
  pattern: TilingPattern,
  target: DrawTarget,
  tileMatrix: Matrix,
  baseColor: Color | undefined,
): boolean {
  const runtime = pattern.runtime;
  const recorder = runtime.recorder;
  const state = runtime.patternState;
  if (state.active.has(pattern.object)) {
    addProblem(recorder, 'Ciclo de anidamiento en un patrón de mosaico');
    return true;
  }
  if (state.active.size >= MAX_PATTERN_DEPTH) {
    addProblem(recorder, `La anidación de patrones supera el límite de ${MAX_PATTERN_DEPTH}`);
    return true;
  }
  runtime.document.chargeWork(PATTERN_WORK);
  let bytes = state.streamBytes.get(pattern.stream);
  if (bytes === undefined) {
    try {
      const remaining = MAX_PATTERN_TOTAL_BYTES - state.bytes;
      if (remaining <= 0) {
        addProblem(recorder, 'Se superó el presupuesto de bytes de patrones de la página');
        return true;
      }
      bytes = runtime.document.readStream(
        pattern.stream,
        Math.min(MAX_PATTERN_STREAM_BYTES, remaining),
        'salvage',
      );
      state.streamBytes.set(pattern.stream, bytes);
      state.bytes += bytes.length;
    } catch (error) {
      if (error instanceof PdfError) {
        addProblem(recorder, `No se pudo leer el patrón de mosaico: ${error.message}`);
        return true;
      }
      throw error;
    }
  }
  const graphics = createGraphicsState(tileMatrix);
  const cell = { opaque: true };
  graphics.cell = cell;
  if (pattern.paintType === 2 && baseColor !== undefined) {
    graphics.fillSpace = DEVICE_RGB;
    graphics.strokeSpace = DEVICE_RGB;
    graphics.fillColor = baseColor;
    graphics.strokeColor = baseColor;
  }
  const context: InterpreterContext = {
    document: runtime.document,
    page: runtime.page,
    target,
    recorder,
    stack: createGraphicsStateStack(),
    path: createPathState(recorder),
    numbers: new Float64Array(MAX_COLOR_COMPONENTS),
    fonts: runtime.fonts,
    textObject: createTextObjectState(),
    imageState: runtime.imageState,
    drawImages: true,
    marked: createMarkedContent(),
    optionalContent: runtime.optionalContent,
    glyphs: runtime.glyphs,
    operatorBudget: runtime.operatorBudget,
    formState: runtime.formState,
    patternState: state,
    graphics,
    resources: pattern.resources ?? runtime.fallbackResources,
    bxDepth: 0,
    colorLocked: pattern.paintType === 2,
    retainsInlineImages: false,
    maxGlyphs: runtime.maxGlyphs,
    streamed: runtime.streamed,
    lockedColorProblemReported: false,
    interpretContent: () => {},
    interpretChunked: () => {},
    runOperator: () => {},
    reader: undefined,
  };
  attachExecutors(context);
  state.active.add(pattern.object);
  const guardsClips = target.saveClip !== undefined && target.restoreClip !== undefined;
  if (guardsClips) target.saveClip?.();
  try {
    if (pattern.paintType === 1) {
      runWithCmykConversion(context.document, pattern.directCmyk, () => {
        applyInitialColorSpace(context.document, context.resources, context.graphics);
      });
    }
    target.clipPath?.(createBBoxPath(pattern.bbox), 'nonzero', tileMatrix);
    runWithCmykConversion(context.document, pattern.directCmyk, () => {
      context.interpretContent(bytes);
    });
  } catch (error) {
    if (error instanceof PdfError) addProblem(recorder, error.message);
    else throw error;
  } finally {
    endTextKnockout(context.textObject, target);
    state.active.delete(pattern.object);
    if (guardsClips) {
      for (let index = 0; index <= context.stack.saved.length; index += 1) target.restoreClip?.();
    }
  }
  return cell.opaque;
}
