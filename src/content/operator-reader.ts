import { createContentTokenizer, nextContentToken } from './content-tokenizer.ts';
import { readInlineImage } from './inline-image.ts';
import { createInlineImageReader, type InlineComponents } from './inline-image-end.ts';
import { type Operand, readOperand } from './operand-parser.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export const MAX_OPERANDS = 64;
export const MAX_OPERATORS = 1 << 24;

const OPERATOR_WORK = 64;
const CONTENT_BYTE_WORK = 4;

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
  inlineComponents: InlineComponents = () => undefined,
): void {
  const tokenizer = createContentTokenizer(bytes);
  const ring: OperandRing = {
    items: new Array<Operand>(MAX_OPERANDS).fill(null),
    start: 0,
    count: 0,
    overflowReported: false,
  };
  const operands: Operand[] = [];
  const inlineImages = createInlineImageReader(inlineComponents, budget.charge);

  let chargedBytes = 0;
  const chargeContent = (operatorWork: number): void => {
    const { position } = tokenizer.lexer;
    budget.charge?.(operatorWork + (position - chargedBytes) * CONTENT_BYTE_WORK);
    chargedBytes = position;
  };

  for (;;) {
    const kind = nextContentToken(tokenizer);
    switch (kind) {
      case 'end':
        chargeContent(0);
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
        chargeContent(OPERATOR_WORK);
        const operator = tokenizer.token.text;
        if (operator === 'BI') {
          clearRing(ring);
          const image = readInlineImage(tokenizer, recorder, inlineImages);
          if (image !== undefined) {
            consume(operator, [image.dictionary, { kind: 'string', bytes: image.data }]);
          }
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
