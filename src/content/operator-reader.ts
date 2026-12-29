import type { ContentSource } from '../cos/content-source.ts';
import { isWhitespace } from '../cos/lexer.ts';
import {
  type ContentTokenizer,
  createContentTokenizer,
  nextContentToken,
  type TokenKind,
} from './content-tokenizer.ts';
import { readInlineImage } from './inline-image.ts';
import {
  createInlineImageReader,
  type InlineComponents,
  type InlineImageReader,
} from './inline-image-end.ts';
import { type Operand, readOperand } from './operand-parser.ts';
import { type PathRun, type PathSink, readPathRun } from './path-run.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const MAX_OPERANDS = 64;
export const MAX_OPERATORS = 1 << 28;

const OPERATOR_WORK = 64;
const CONTENT_BYTE_WORK = 4;
const PERCENT = 0x25;
const LINE_FEED = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const WINDOW_BYTES = 1024 * 1024;
const MAX_WINDOW_BYTES = 64 * 1024 * 1024;
const LOOKAHEAD_BYTES = 64 * 1024;
const INLINE_IMAGE_BYTES = 256 * 1024;
const TAIL_BYTES = 512;

export type OperatorConsumer = (
  operator: string,
  operands: readonly Operand[],
  tokenizer?: ContentTokenizer,
) => void;

export type OperatorBudget = {
  readonly limit: number;
  remaining: number;
  reported: boolean;
  readonly charge: ((units: number) => void) | undefined;
  readonly stop?: (() => boolean) | undefined;
};

export function createOperatorBudget(
  limit = MAX_OPERATORS,
  charge?: (units: number) => void,
  stop?: () => boolean,
): OperatorBudget {
  return { limit, remaining: limit, reported: false, charge, stop };
}

type OperandRing = {
  readonly items: Operand[];
  start: number;
  count: number;
  overflowReported: boolean;
};

type Reading = {
  readonly recorder: ProblemRecorder;
  readonly consume: OperatorConsumer;
  readonly budget: OperatorBudget;
  readonly ring: OperandRing;
  readonly operands: Operand[];
  readonly inlineImages: InlineImageReader;
  readonly sink: PathSink | undefined;
  readonly run: PathRun;
  chargedBytes: number;
};

const STOPPED = -1;

export function readContentOperators(
  bytes: Uint8Array,
  recorder: ProblemRecorder,
  consume: OperatorConsumer,
  budget = createOperatorBudget(),
  inlineComponents: InlineComponents = () => undefined,
): void {
  const reading = createReading(recorder, consume, budget, inlineComponents);
  readWindow(reading, createContentTokenizer(bytes), true);
}

export type ChunkedContent = {
  readonly source: ContentSource;
  readonly recorder: ProblemRecorder;
  readonly consume: OperatorConsumer;
  readonly budget: OperatorBudget;
  readonly inlineComponents?: InlineComponents;
  readonly sink?: PathSink;
  readonly windowBytes?: number;
};

export function readChunkedOperators({
  source,
  recorder,
  consume,
  budget,
  inlineComponents = () => undefined,
  sink,
  windowBytes = WINDOW_BYTES,
}: ChunkedContent): void {
  const reading = createReading(recorder, consume, budget, inlineComponents, sink);
  let buffer = new Uint8Array(windowBytes);
  let length = 0;
  let final = false;
  let inComment = false;
  for (;;) {
    while (!final && length < buffer.length) {
      const read = source.read(buffer.subarray(length));
      final = read === 0;
      length += read;
    }
    const trivia = skipLeadingTrivia(buffer, length, inComment);
    inComment = trivia.inComment;
    if (trivia.length > 0) {
      buffer.copyWithin(0, trivia.length, length);
      length -= trivia.length;
      reading.chargedBytes -= trivia.length;
      reading.inlineImages.unvalidatedFrom -= trivia.length;
      if (!final) continue;
    }
    const resume = readWindow(reading, createContentTokenizer(buffer.subarray(0, length)), final);
    if (resume === STOPPED) return;
    if (resume > 0) {
      buffer.copyWithin(0, resume, length);
      length -= resume;
      reading.chargedBytes -= resume;
      reading.inlineImages.unvalidatedFrom -= resume;
      continue;
    }
    if (buffer.length >= MAX_WINDOW_BYTES) {
      addProblem(recorder, `Un operador del content stream ocupa más de ${MAX_WINDOW_BYTES} bytes`);
      return;
    }
    const grown = new Uint8Array(buffer.length * 2);
    grown.set(buffer.subarray(0, length));
    buffer = grown;
  }
}

function skipLeadingTrivia(
  buffer: Uint8Array,
  length: number,
  startsInComment: boolean,
): { readonly length: number; readonly inComment: boolean } {
  let inComment = startsInComment;
  let position = 0;
  for (; position < length; position += 1) {
    const byte = buffer[position] ?? 0;
    if (inComment) inComment = byte !== LINE_FEED && byte !== CARRIAGE_RETURN;
    else if (byte === PERCENT) inComment = true;
    else if (!isWhitespace(byte)) break;
  }
  return { length: position, inComment };
}

function createReading(
  recorder: ProblemRecorder,
  consume: OperatorConsumer,
  budget: OperatorBudget,
  inlineComponents: InlineComponents,
  sink?: PathSink,
): Reading {
  return {
    recorder,
    consume,
    budget,
    ring: {
      items: new Array<Operand>(MAX_OPERANDS).fill(null),
      start: 0,
      count: 0,
      overflowReported: false,
    },
    operands: [],
    inlineImages: createInlineImageReader(inlineComponents, budget.charge),
    sink,
    run: { end: 0, operators: 0 },
    chargedBytes: 0,
  };
}

function readWindow(reading: Reading, tokenizer: ContentTokenizer, final: boolean): number {
  const { recorder, consume, budget, ring, operands } = reading;
  const { length } = tokenizer.bytes;
  const { lexer } = tokenizer;
  const resumable = !final || reading.sink !== undefined;
  const refillFrom = final ? Number.POSITIVE_INFINITY : length - LOOKAHEAD_BYTES;
  let resume = 0;
  let problems = recorder.problems.length;
  let problemCount = recorder.problemCount;

  const rewind = (): number => {
    recorder.problems.length = problems;
    recorder.problemCount = problemCount;
    clearRing(ring);
    return resume;
  };
  const chargeContent = (operatorWork: number): void => {
    const { position } = lexer;
    budget.charge?.(operatorWork + (position - reading.chargedBytes) * CONTENT_BYTE_WORK);
    reading.chargedBytes = position;
  };

  const skipPathRuns = (): void => {
    const { sink, run } = reading;
    if (sink === undefined || ring.count > 0) return;
    for (;;) {
      readPathRun(tokenizer.bytes, lexer.position, sink, budget.remaining, run);
      if (run.operators === 0) return;
      lexer.position = run.end;
      budget.remaining -= run.operators;
      chargeContent(OPERATOR_WORK * run.operators);
      resume = run.end;
      problems = recorder.problems.length;
      problemCount = recorder.problemCount;
    }
  };

  if (budget.stop?.() === true) return STOPPED;
  if (resumable) skipPathRuns();
  for (;;) {
    const kind = nextContentToken(tokenizer);
    if (!final && isCutShort(kind, lexer.position, length)) return rewind();
    switch (kind) {
      case 'end':
        chargeContent(0);
        return STOPPED;
      case 'operator': {
        if (budget.remaining <= 0) {
          if (!budget.reported) {
            budget.reported = true;
            addProblem(
              recorder,
              `Se superó el tope de ${budget.limit} operadores en el content stream`,
            );
          }
          return STOPPED;
        }
        const operator = tokenizer.token.text;
        if (operator === 'BI') {
          if (!final && length - lexer.position < INLINE_IMAGE_BYTES) return rewind();
          clearRing(ring);
          const { inlineImages } = reading;
          const { measureBudget, unvalidatedFrom } = inlineImages;
          const partial = !final && (resume > 0 || length < MAX_WINDOW_BYTES);
          const image = readInlineImage(tokenizer, recorder, inlineImages, partial);
          if (image === 'incomplete' || (partial && lexer.position > length - TAIL_BYTES)) {
            Object.assign(inlineImages, { measureBudget, unvalidatedFrom });
            return rewind();
          }
          budget.remaining -= 1;
          chargeContent(OPERATOR_WORK);
          if (image !== undefined) {
            const data = final ? image.data : image.data.slice();
            consume(operator, [image.dictionary, { kind: 'string', bytes: data }]);
          }
        } else {
          budget.remaining -= 1;
          chargeContent(OPERATOR_WORK);
          copyRing(ring, operands);
          clearRing(ring);
          consume(operator, operands, tokenizer);
        }
        if (budget.stop?.() === true) return STOPPED;
        if (!resumable) continue;
        resume = lexer.position;
        problems = recorder.problems.length;
        problemCount = recorder.problemCount;
        skipPathRuns();
        if (resume > refillFrom) return resume;
        continue;
      }
      case 'number':
      case 'name':
      case 'string':
      case 'boolean':
      case 'null':
      case 'array-open':
      case 'dictionary-open': {
        const operand = readOperand(tokenizer, recorder);
        if (operand !== undefined) pushOperand(ring, recorder, operand);
        continue;
      }
      case 'array-close':
        addProblem(recorder, 'Cierre de array inesperado en el content stream');
        continue;
      case 'dictionary-close':
        addProblem(recorder, 'Cierre de diccionario inesperado en el content stream');
        continue;
      case 'malformed':
        addProblem(recorder, tokenizer.token.text);
        continue;
    }
  }
}

function isCutShort(kind: TokenKind, position: number, length: number): boolean {
  return position >= length || (kind === 'malformed' && length - position < LOOKAHEAD_BYTES);
}

export function lastNumbers(
  operands: readonly Operand[],
  count: number,
  out: Float64Array,
): boolean {
  const start = operands.length - count;
  if (start < 0) return false;
  for (let index = 0; index < count; index += 1) {
    const value = operands[start + index];
    if (typeof value !== 'number') return false;
    out[index] = value;
  }
  return true;
}

export function lastNameOperand(operands: readonly Operand[]): string | undefined {
  const value = operands[operands.length - 1];
  if (value !== null && typeof value === 'object' && value.kind === 'name') return value.value;
  return undefined;
}

function pushOperand(ring: OperandRing, recorder: ProblemRecorder, value: Operand): void {
  if (ring.count < MAX_OPERANDS) {
    ring.items[(ring.start + ring.count) % MAX_OPERANDS] = value;
    ring.count += 1;
    return;
  }
  ring.items[ring.start] = value;
  ring.start = (ring.start + 1) % MAX_OPERANDS;
  if (!ring.overflowReported) {
    addProblem(recorder, `Se superó el tope de ${MAX_OPERANDS} operandos acumulados`);
    ring.overflowReported = true;
  }
}

function copyRing(ring: OperandRing, target: Operand[]): void {
  target.length = 0;
  let index = ring.start;
  for (let offset = 0; offset < ring.count; offset += 1) {
    const value = ring.items[index];
    if (value !== undefined) target.push(value);
    index += 1;
    if (index === MAX_OPERANDS) index = 0;
  }
}

function clearRing(ring: OperandRing): void {
  ring.start = 0;
  ring.count = 0;
  ring.overflowReported = false;
}
