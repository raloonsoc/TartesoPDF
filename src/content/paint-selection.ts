import type { CellOpacity, PaintSource, TransferTable } from './draw-target.ts';
import type { GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import type { SelectedPattern } from './pattern.ts';
import { addProblem } from './problem-report.ts';
import { fillTransfer, strokeTransfer } from './transfer.ts';

export function fillPatternSource(context: InterpreterContext): PaintSource | undefined {
  return patternSource(context, false);
}

export function strokePatternSource(context: InterpreterContext): PaintSource | undefined {
  return patternSource(context, true);
}

function patternSource(context: InterpreterContext, stroke: boolean): PaintSource | undefined {
  const graphics: GraphicsState = context.graphics;
  const selection = stroke ? graphics.strokePattern : graphics.fillPattern;
  if (selection === undefined) {
    addProblem(
      context.recorder,
      `No se seleccionó ningún patrón para el ${stroke ? 'trazo' : 'relleno'}`,
    );
    return undefined;
  }
  const transfer = stroke ? strokeTransfer(graphics) : fillTransfer(graphics);
  return buildPatternSource(selection, graphics.defaultMatrix, transfer, graphics.cell);
}

function buildPatternSource(
  selection: SelectedPattern,
  baseMatrix: Matrix,
  transfer: TransferTable | undefined,
  enclosing: CellOpacity | undefined,
): PaintSource {
  const pattern = selection.pattern;
  if (pattern.kind === 'shading-pattern') {
    return {
      kind: 'shading',
      shading: pattern.shading,
      matrix: multiply(pattern.matrix, baseMatrix),
      allowBackground: true,
      transfer,
    };
  }
  return {
    kind: 'tiling',
    pattern,
    matrix: multiply(pattern.matrix, baseMatrix),
    baseColor: selection.baseColor,
    transfer,
    enclosing,
  };
}
