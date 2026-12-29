import type { ContentSource } from '../cos/content-source.ts';
import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import type { Page } from '../cos/page-tree.ts';
import type { ContentTokenizer } from './content-tokenizer.ts';
import type { DrawTarget } from './draw-target.ts';
import type { FontCache } from './font-cache.ts';
import type { FormLook } from './form-look.ts';
import type { GraphicsState, GraphicsStateStack } from './graphics-state.ts';
import type { PageImageState } from './image-cache.ts';
import type { MarkedContent } from './marked-content.ts';
import type { OptionalContent } from './optional-content.ts';
import { lastNumbers, type OperatorBudget, type OperatorConsumer } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import type { PathState } from './path-builder.ts';
import type { PatternState } from './pattern.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import type { TextObjectState } from './text-state.ts';
import type { GlyphState } from './type3-glyphs.ts';
import type { StreamedBytes } from './content-stream.ts';

export type OperatorHandler = (
  context: InterpreterContext,
  operands: readonly Operand[],
  operator: string,
) => void;

export type FormState = {
  readonly active: Set<PdfStream>;
  readonly failed: Set<PdfStream>;
  readonly streamBytes: Map<PdfStream, Uint8Array>;
  readonly chunked: Set<PdfStream>;
  readonly looks: FormLook[];
  readonly drawn: Set<PdfStream>;
  repeatedBytes: number;
  bytes: number;
};

export type InterpreterContext = {
  readonly document: CosDocument;
  readonly page: Page;
  target: DrawTarget;
  readonly recorder: ProblemRecorder;
  stack: GraphicsStateStack;
  path: PathState;
  readonly numbers: Float64Array;
  readonly fonts: FontCache;
  textObject: TextObjectState;
  readonly imageState: PageImageState;
  readonly drawImages: boolean;
  marked: MarkedContent;
  readonly optionalContent: OptionalContent;
  readonly glyphs: GlyphState;
  readonly operatorBudget: OperatorBudget;
  readonly formState: FormState;
  readonly patternState: PatternState;
  graphics: GraphicsState;
  resources: PdfDictionary | undefined;
  bxDepth: number;
  colorLocked: boolean;
  retainsInlineImages: boolean;
  readonly maxGlyphs: number;
  readonly streamed: StreamedBytes;
  lockedColorProblemReported: boolean;
  interpretContent: (bytes: Uint8Array) => void;
  interpretChunked: (source: ContentSource) => void;
  runOperator: OperatorConsumer;
  reader: ContentTokenizer | undefined;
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
