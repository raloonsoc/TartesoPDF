import type { CosDocument } from '../cos/document.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { PdfStream } from '../cos/objects.ts';
import type { Page } from '../cos/page-tree.ts';
import { COLOR_HANDLERS } from './color-operators.ts';
import { readContentBytes } from './content-stream.ts';
import type { DrawTarget } from './draw-target.ts';
import { type FontCache, createFontCache } from './font-cache.ts';
import { createGraphicsState, createGraphicsStateStack } from './graphics-state.ts';
import { createPageImageState } from './image-cache.ts';
import { IMAGE_HANDLERS } from './image-operators.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import type { Matrix } from './matrix.ts';
import { createOperatorBudget, readContentOperators } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { PATH_HANDLERS } from './path-operators.ts';
import { createPathState } from './path-builder.ts';
import { addProblem, createProblemRecorder } from './problem-report.ts';
import { STATE_HANDLERS } from './state-operators.ts';
import { TEXT_HANDLERS } from './text-operators.ts';
import { createTextObjectState } from './text-state.ts';

export type ContentReport = {
  readonly problems: readonly string[];
  readonly problemCount: number;
};

export type InterpretOptions = {
  readonly drawImages?: boolean;
};

const MAX_NUMERIC_OPERANDS = 6;

const IGNORED_OPERATORS: readonly string[] = [
  'sh',
  'BMC',
  'BDC',
  'EMC',
  'MP',
  'DP',
  'd0',
  'd1',
  'BI',
];

export function interpretPage(
  document: CosDocument,
  page: Page,
  initialMatrix: Matrix,
  target: DrawTarget,
  fonts?: FontCache,
  options?: InterpretOptions,
): ContentReport {
  const recorder = createProblemRecorder();
  const bytes = readContentBytes(document, page, recorder);
  const operatorBudget = createOperatorBudget();
  const formState = {
    active: new Set<PdfStream>(),
    failed: new Set<PdfStream>(),
    invocations: 0,
    bytes: 0,
  };
  const context: InterpreterContext = {
    document,
    page,
    target,
    recorder,
    stack: createGraphicsStateStack(),
    path: createPathState(recorder),
    numbers: new Float64Array(MAX_NUMERIC_OPERANDS),
    fonts: fonts ?? createFontCache(document),
    textObject: createTextObjectState(),
    imageState: createPageImageState(),
    drawImages: options?.drawImages !== false,
    operatorBudget,
    formState,
    graphics: createGraphicsState(initialMatrix),
    resources: page.resources,
    bxDepth: 0,
    interpretContent: () => {},
  };
  context.interpretContent = (contentBytes) => {
    readContentOperators(
      contentBytes,
      recorder,
      (operator, operands) => {
        dispatch(context, operator, operands);
      },
      operatorBudget,
    );
  };
  context.interpretContent(bytes);
  return { problems: recorder.problems, problemCount: recorder.problemCount };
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
  for (const entry of TEXT_HANDLERS) handlers.set(entry[0], entry[1]);
  for (const entry of IMAGE_HANDLERS) handlers.set(entry[0], entry[1]);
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
