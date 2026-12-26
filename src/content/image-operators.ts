import { loadPageImage } from './image-cache.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { lastNameOperand } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import { addProblem } from './problem-report.ts';

export const IMAGE_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['Do', opDrawXObject],
];

function opDrawXObject(
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
): void {
  if (!context.drawImages) return;
  const name = lastNameOperand(operands);
  if (name === undefined) {
    addProblem(context.recorder, `Operandos incorrectos para el operador ${operator}`);
    return;
  }
  const image = loadPageImage(context.document, context.page.resources, name, context.imageState);
  const unitMatrix: Matrix = {
    a: 1 / image.width,
    b: 0,
    c: 0,
    d: -1 / image.height,
    e: 0,
    f: 1,
  };
  context.target.drawImage(image, multiply(unitMatrix, context.graphics.ctm));
}
