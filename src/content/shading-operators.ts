import { PdfError } from '../cos/pdf-error.ts';
import { fillPaintFromState } from './graphics-state.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { isHidden } from './marked-content.ts';
import { lastNameOperand } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { addProblem } from './problem-report.ts';
import { type Shading, resolveNamedShading } from './shading.ts';
import { fillTransfer } from './transfer.ts';

export const SHADING_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['sh', opShading],
];

function opShading(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (context.colorLocked || isHidden(context)) return;
  const name = lastNameOperand(operands);
  if (name === undefined) {
    addProblem(context.recorder, `Operandos incorrectos para el operador ${operator}`);
    return;
  }
  let shading: Shading;
  try {
    shading = resolveNamedShading(context.document, context.resources, name);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
    return;
  }
  if (shading.kind === 'mesh' && shading.problem !== undefined) {
    addProblem(context.recorder, shading.problem);
  }
  const paintShading = context.target.paintShading;
  if (paintShading === undefined) return;
  paintShading.call(
    context.target,
    {
      kind: 'shading',
      shading,
      matrix: context.graphics.ctm,
      allowBackground: false,
      transfer: fillTransfer(context.graphics),
    },
    fillPaintFromState(context.graphics),
  );
}
