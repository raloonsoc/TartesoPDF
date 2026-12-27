import { PdfError } from '../cos/pdf-error.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import type { Operand } from './operand-parser.ts';
import { isContentVisible, readPropertyList } from './optional-content.ts';
import { addProblem } from './problem-report.ts';

const MAX_MARKED_CONTENT_DEPTH = 1024;
const OPTIONAL_CONTENT_TAG = 'OC';

export type MarkedContent = {
  readonly hiding: boolean[];
  hidden: number;
  overflow: number;
};

export const MARKED_CONTENT_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['BMC', opBeginMarked],
  ['BDC', opBeginMarkedWithProperties],
  ['EMC', opEndMarked],
];

export function createMarkedContent(): MarkedContent {
  return { hiding: [], hidden: 0, overflow: 0 };
}

export function isHidden(context: InterpreterContext): boolean {
  return context.marked.hidden > 0;
}

function push(marked: MarkedContent, hides: boolean): void {
  if (marked.hiding.length >= MAX_MARKED_CONTENT_DEPTH) {
    marked.overflow += 1;
    return;
  }
  marked.hiding.push(hides);
  if (hides) marked.hidden += 1;
}

function opBeginMarked(context: InterpreterContext): void {
  push(context.marked, false);
}

function opBeginMarkedWithProperties(
  context: InterpreterContext,
  operands: readonly Operand[],
): void {
  push(context.marked, hidesContent(context, operands));
}

function hidesContent(context: InterpreterContext, operands: readonly Operand[]): boolean {
  const tag = operands[operands.length - 2];
  const properties = operands[operands.length - 1];
  if (tag === null || typeof tag !== 'object' || tag.kind !== 'name') return false;
  if (tag.value !== OPTIONAL_CONTENT_TAG || properties === undefined) return false;
  try {
    const list = readPropertyList(context.document, context.resources, properties);
    return list !== undefined && !isContentVisible(context, list);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
    return false;
  }
}

function opEndMarked(context: InterpreterContext): void {
  const marked = context.marked;
  if (marked.overflow > 0) {
    marked.overflow -= 1;
    return;
  }
  if (marked.hiding.pop() === true) marked.hidden -= 1;
}
