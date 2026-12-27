import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { GraphicsState } from './graphics-state.ts';
import { inlineColorComponents } from './image-operators.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { runNestedContent } from './nested-content.ts';
import type { Operand } from './operand-parser.ts';
import { createOperatorBudget, readContentOperators } from './operator-reader.ts';
import { addProblem } from './problem-report.ts';
import type { Type3Program } from './type3-font.ts';

const MAX_GLYPH_DEPTH = 4;
const MAX_GLYPH_PROCEDURE_OPERATORS = 1 << 16;
const MAX_CACHED_GLYPH_OPERATORS = 1 << 20;
const MAX_GLYPH_PROCEDURE_BYTES = 16 * 1024 * 1024;
const GLYPH_WORK = 256;
const REPLAYED_OPERATOR_WORK = 64;

type GlyphOperator = {
  readonly operator: string;
  readonly operands: readonly Operand[];
};

export type GlyphState = {
  readonly active: Set<PdfStream>;
  readonly bytes: Map<PdfStream, Uint8Array>;
  readonly parsed: Map<PdfDictionary | undefined, Map<PdfStream, readonly GlyphOperator[]>>;
  readonly failed: Set<PdfStream>;
  byteCount: number;
  operatorCount: number;
};

export function createGlyphState(): GlyphState {
  return {
    active: new Set(),
    bytes: new Map(),
    parsed: new Map(),
    failed: new Set(),
    byteCount: 0,
    operatorCount: 0,
  };
}

export const GLYPH_HANDLERS: readonly (readonly [string, OperatorHandler])[] = [
  ['d0', opColoredGlyph],
  ['d1', opUncoloredGlyph],
];

function opColoredGlyph(context: InterpreterContext): void {
  if (context.glyphs.active.size === 0) return;
  const graphics = context.graphics;
  if (graphics.fillPattern !== undefined || graphics.strokePattern !== undefined) return;
  graphics.defaultMatrix = graphics.ctm;
}

function opUncoloredGlyph(context: InterpreterContext): void {
  if (context.glyphs.active.size === 0) return;
  const graphics = context.graphics;
  graphics.strokeSpace = graphics.fillSpace;
  graphics.strokeColor = graphics.fillColor;
  graphics.strokePattern = graphics.fillPattern;
  context.colorLocked = true;
  context.lockedColorProblemReported = true;
}

export function paintType3Glyphs(
  context: InterpreterContext,
  program: Type3Program,
  codes: Uint32Array,
  placeGlyph: (index: number) => Matrix,
): void {
  const resources = program.resources ?? context.page.resources;
  const parent = context.graphics;
  for (let index = 0; index < codes.length; index++) {
    context.document.chargeWork(GLYPH_WORK);
    try {
      const stream = program.procedure(codes[index] ?? 0);
      if (stream === undefined) continue;
      const ctm = multiply(multiply(program.matrix, placeGlyph(index)), parent.ctm);
      paintGlyph(context, stream, { ...parent, ctm }, resources);
    } catch (error) {
      if (!(error instanceof PdfError)) throw error;
      addProblem(context.recorder, error.message);
    }
  }
}

function paintGlyph(
  context: InterpreterContext,
  stream: PdfStream,
  graphics: GraphicsState,
  resources: PdfDictionary | undefined,
): void {
  const { active } = context.glyphs;
  if (active.has(stream) || active.size >= MAX_GLYPH_DEPTH) {
    throw new PdfError('Se cortó la recursión de una fuente Type 3');
  }
  runNestedContent(context, { graphics, resources }, () => {
    active.add(stream);
    try {
      replay(context, parseProcedure(context, stream));
    } finally {
      active.delete(stream);
    }
  });
}

function replay(context: InterpreterContext, operators: readonly GlyphOperator[]): void {
  const budget = context.operatorBudget;
  for (const { operator, operands } of operators) {
    if (budget.remaining <= 0) {
      reportOperatorLimit(context);
      return;
    }
    budget.remaining -= 1;
    budget.charge?.(REPLAYED_OPERATOR_WORK);
    context.runOperator(operator, operands);
  }
}

function reportOperatorLimit(context: InterpreterContext): void {
  const budget = context.operatorBudget;
  if (budget.reported) return;
  budget.reported = true;
  addProblem(context.recorder, `Se superó el tope de ${budget.limit} operadores en los charprocs`);
}

function parseProcedure(context: InterpreterContext, stream: PdfStream): readonly GlyphOperator[] {
  const state = context.glyphs;
  let byStream = state.parsed.get(context.resources);
  const known = byStream?.get(stream);
  if (known !== undefined) return known;
  const operators: GlyphOperator[] = [];
  readContentOperators(
    readProcedureBytes(context, stream),
    context.recorder,
    (operator, operands) => {
      operators.push({ operator, operands: [...operands] });
    },
    createOperatorBudget(MAX_GLYPH_PROCEDURE_OPERATORS, context.operatorBudget.charge),
    (colorSpace) => inlineColorComponents(context, colorSpace),
  );
  if (state.operatorCount + operators.length <= MAX_CACHED_GLYPH_OPERATORS) {
    state.operatorCount += operators.length;
    if (byStream === undefined) {
      byStream = new Map();
      state.parsed.set(context.resources, byStream);
    }
    byStream.set(stream, operators);
  }
  return operators;
}

function readProcedureBytes(context: InterpreterContext, stream: PdfStream): Uint8Array {
  const state = context.glyphs;
  const known = state.bytes.get(stream);
  if (known !== undefined) return known;
  if (state.failed.has(stream)) throw new PdfError('No se pudo leer un charproc Type 3');
  try {
    const bytes = context.document.readStream(stream, MAX_GLYPH_PROCEDURE_BYTES - state.byteCount);
    state.byteCount += bytes.length;
    state.bytes.set(stream, bytes);
    return bytes;
  } catch (error) {
    if (error instanceof PdfError) state.failed.add(stream);
    throw error;
  }
}
