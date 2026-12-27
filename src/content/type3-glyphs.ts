import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { mergeResources } from './glyph-resources.ts';
import type { GraphicsState } from './graphics-state.ts';
import { inlineColorComponents } from './image-operators.ts';
import type { InterpreterContext, OperatorHandler } from './interpreter-context.ts';
import { type Matrix, multiply } from './matrix.ts';
import { runNestedContent } from './nested-content.ts';
import type { Operand } from './operand-parser.ts';
import { readContentOperators } from './operator-reader.ts';
import { addProblem } from './problem-report.ts';
import type { Type3Program } from './type3-font.ts';

const MAX_GLYPH_DEPTH = 4;
const MAX_CACHED_GLYPH_UNITS = 1 << 20;
const STRING_BYTES_PER_UNIT = 16;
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
  readonly shared: Map<PdfStream, readonly GlyphOperator[]>;
  readonly specific: Map<PdfDictionary | undefined, Map<PdfStream, readonly GlyphOperator[]>>;
  readonly oversized: Set<PdfStream>;
  readonly merged: Map<PdfDictionary, PdfDictionary>;
  readonly failed: Set<PdfStream>;
  byteCount: number;
  retainedUnits: number;
};

export function createGlyphState(): GlyphState {
  return {
    active: new Set(),
    bytes: new Map(),
    shared: new Map(),
    specific: new Map(),
    oversized: new Set(),
    merged: new Map(),
    failed: new Set(),
    byteCount: 0,
    retainedUnits: 0,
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
  graphics.strokeAlpha = graphics.fillAlpha;
  context.colorLocked = true;
  context.lockedColorProblemReported = true;
}

export function paintType3Glyphs(
  context: InterpreterContext,
  program: Type3Program,
  codes: Uint32Array,
  placeGlyph: (index: number) => Matrix,
): void {
  const resources = program.resources ?? inheritedResources(context);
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

function inheritedResources(context: InterpreterContext): PdfDictionary | undefined {
  const page = context.page.resources;
  const enclosing = context.resources;
  if (enclosing === undefined || enclosing === page) return page;
  const known = context.glyphs.merged.get(enclosing);
  if (known !== undefined) return known;
  try {
    const merged = mergeResources(context.document, page, enclosing);
    context.glyphs.merged.set(enclosing, merged);
    return merged;
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, error.message);
    return page;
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
      runProcedure(context, stream);
    } finally {
      active.delete(stream);
    }
  });
}

function runProcedure(context: InterpreterContext, stream: PdfStream): void {
  const state = context.glyphs;
  const known = state.shared.get(stream) ?? state.specific.get(context.resources)?.get(stream);
  context.retainsInlineImages = !state.oversized.has(stream);
  if (known === undefined) interpretProcedure(context, stream);
  else replay(context, known);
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

function interpretProcedure(context: InterpreterContext, stream: PdfStream): void {
  const state = context.glyphs;
  const { resources } = context;
  let recorded: GlyphOperator[] | undefined = state.oversized.has(stream) ? undefined : [];
  let units = 0;
  let dependsOnResources = false;
  readContentOperators(
    readProcedureBytes(context, stream),
    context.recorder,
    (operator, operands) => {
      if (recorded !== undefined) {
        units += operands.reduce<number>((total, operand) => total + weigh(operand), 1);
        if (state.retainedUnits + units <= MAX_CACHED_GLYPH_UNITS) {
          recorded.push({ operator, operands: [...operands] });
        } else {
          recorded = undefined;
          state.oversized.add(stream);
          context.retainsInlineImages = false;
        }
      }
      context.runOperator(operator, operands);
    },
    context.operatorBudget,
    (colorSpace) => {
      dependsOnResources = true;
      return inlineColorComponents(context, colorSpace);
    },
  );
  if (recorded === undefined || context.operatorBudget.remaining <= 0) return;
  state.retainedUnits += units;
  if (!dependsOnResources) {
    state.shared.set(stream, recorded);
    return;
  }
  const byStream = state.specific.get(resources) ?? new Map();
  state.specific.set(resources, byStream.set(stream, recorded));
}

function weigh(operand: PdfObject): number {
  if (operand === null || typeof operand !== 'object') return 1;
  switch (operand.kind) {
    case 'string':
      return 1 + Math.ceil(operand.bytes.length / STRING_BYTES_PER_UNIT);
    case 'array':
      return operand.items.reduce<number>((total, item) => total + weigh(item), 1);
    case 'dictionary': {
      let total = 1;
      for (const value of operand.entries.values()) total += weigh(value);
      return total;
    }
    default:
      return 1;
  }
}

function readProcedureBytes(context: InterpreterContext, stream: PdfStream): Uint8Array {
  const state = context.glyphs;
  const known = state.bytes.get(stream);
  if (known !== undefined) return known;
  if (state.failed.has(stream)) throw new PdfError('No se pudo leer un charproc Type 3');
  try {
    const limit = MAX_GLYPH_PROCEDURE_BYTES - state.byteCount;
    const bytes = context.document.readStream(stream, limit, 'salvage');
    state.byteCount += bytes.length;
    state.bytes.set(stream, bytes);
    return bytes;
  } catch (error) {
    if (error instanceof PdfError) state.failed.add(stream);
    throw error;
  }
}
