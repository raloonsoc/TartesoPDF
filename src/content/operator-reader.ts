import { isWhitespace } from '../cos/lexer.ts';
import {
  type ContentTokenizer,
  createContentTokenizer,
  nextContentToken,
} from './content-tokenizer.ts';
import { type Operand, readOperand } from './operand-parser.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const MAX_OPERANDS = 64;
export const MAX_OPERATORS = 8_000_000;

const MAX_INLINE_IMAGE_TOKENS = 64;
const OPERATOR_WORK = 64;
const E_BYTE = 0x45;
const I_BYTE = 0x49;
const SPACE_BYTE = 0x20;

export type OperatorConsumer = (operator: string, operands: readonly Operand[]) => void;

export type OperatorBudget = {
  readonly limit: number;
  remaining: number;
  reported: boolean;
  readonly charge: ((units: number) => void) | undefined;
};

export function createOperatorBudget(
  limit = MAX_OPERATORS,
  charge?: (units: number) => void,
): OperatorBudget {
  return { limit, remaining: limit, reported: false, charge };
}

type OperandRing = {
  readonly items: Operand[];
  start: number;
  count: number;
  overflowReported: boolean;
};

export function readContentOperators(
  bytes: Uint8Array,
  recorder: ProblemRecorder,
  consume: OperatorConsumer,
  budget = createOperatorBudget(),
): void {
  const tokenizer = createContentTokenizer(bytes);
  const ring: OperandRing = {
    items: new Array<Operand>(MAX_OPERANDS).fill(null),
    start: 0,
    count: 0,
    overflowReported: false,
  };
  const operands: Operand[] = [];

  for (;;) {
    const kind = nextContentToken(tokenizer);
    switch (kind) {
      case 'end':
        return;
      case 'operator': {
        if (budget.remaining <= 0) {
          if (!budget.reported) {
            budget.reported = true;
            addProblem(
              recorder,
              `Se superó el tope de ${budget.limit} operadores en el content stream`,
            );
          }
          return;
        }
        budget.remaining -= 1;
        budget.charge?.(OPERATOR_WORK);
        const operator = tokenizer.token.text;
        if (operator === 'BI') {
          clearRing(ring);
          skipInlineImage(tokenizer, recorder);
          continue;
        }
        copyRing(ring, operands);
        clearRing(ring);
        consume(operator, operands);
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

function skipInlineImage(tokenizer: ContentTokenizer, recorder: ProblemRecorder): void {
  let tokenCount = 0;
  let overflowReported = false;
  for (;;) {
    const kind = nextContentToken(tokenizer);
    if (kind === 'end') return;
    if (kind === 'operator' && tokenizer.token.text === 'ID') break;
    if (kind === 'malformed') addProblem(recorder, tokenizer.token.text);
    if (tokenCount < MAX_INLINE_IMAGE_TOKENS) {
      tokenCount += 1;
    } else if (!overflowReported) {
      addProblem(
        recorder,
        `La imagen en línea supera el tope de ${MAX_INLINE_IMAGE_TOKENS} operandos`,
      );
      overflowReported = true;
    }
  }
  skipInlineImageData(tokenizer);
}

function skipInlineImageData(tokenizer: ContentTokenizer): void {
  const { bytes, lexer } = tokenizer;
  let position = lexer.position;
  let previous = SPACE_BYTE;
  const separator = bytes[position];
  if (separator !== undefined && isWhitespace(separator)) {
    previous = separator;
    position += 1;
  }
  while (position < bytes.length) {
    const byte = bytes[position];
    if (byte === E_BYTE && bytes[position + 1] === I_BYTE && isWhitespace(previous)) {
      const after = bytes[position + 2];
      if (after === undefined || isWhitespace(after)) {
        lexer.position = position + 2;
        return;
      }
    }
    previous = byte ?? 0;
    position += 1;
  }
  lexer.position = bytes.length;
}
