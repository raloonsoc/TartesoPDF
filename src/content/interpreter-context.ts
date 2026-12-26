import type { CosDocument } from '../cos/document.ts';
import type { Page } from '../cos/page-tree.ts';
import type { DrawTarget } from './draw-target.ts';
import type { FontCache } from './font-cache.ts';
import type { GraphicsState, GraphicsStateStack } from './graphics-state.ts';
import type { PageImageState } from './image-cache.ts';
import { lastNumbers } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import type { PathState } from './path-builder.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import type { TextObjectState } from './text-state.ts';

export type OperatorHandler = (
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
) => void;

export type InterpreterContext = {
  readonly document: CosDocument;
  readonly page: Page;
  readonly target: DrawTarget;
  readonly recorder: ProblemRecorder;
  readonly stack: GraphicsStateStack;
  readonly path: PathState;
  readonly numbers: Float64Array;
  readonly fonts: FontCache;
  readonly textObject: TextObjectState;
  readonly imageState: PageImageState;
  readonly drawImages: boolean;
  graphics: GraphicsState;
  bxDepth: number;
};

export function readNumbers(
  context: InterpreterContext,
  operands: readonly Operand[],
  count: number,
  operator: string,
): boolean {
  if (lastNumbers(operands, count, context.numbers)) return true;
  wrongOperands(context, operator);
  return false;
}

export function wrongOperands(context: InterpreterContext, operator: string): void {
  addProblem(context.recorder, `Operandos incorrectos para el operador ${operator}`);
}
