import { createOperatorBudget, readContentOperators } from './operator-reader.ts';
import type { Operand } from './operand-parser.ts';
import type { ProblemRecorder } from './problem-report.ts';
import { formatNumber } from './generated-appearance.ts';

const MAX_DEFAULT_APPEARANCE_BYTES = 4096;

const MAX_DEFAULT_APPEARANCE_OPERATORS = 256;
const COLOR_COMPONENTS: ReadonlyMap<string, number> = new Map([
  ['g', 1],
  ['rg', 3],
  ['k', 4],
]);

type DefaultAppearance = {
  readonly fontName: string | undefined;
  readonly fontSize: number;
  readonly color: string;
};

export function parseDefaultAppearance(
  bytes: Uint8Array,
  recorder: ProblemRecorder,
): DefaultAppearance {
  let fontName: string | undefined;
  let fontSize = 0;
  let color = '0 g';
  const consume = (operator: string, operands: readonly Operand[]): void => {
    if (operator === 'Tf') {
      const [name, size] = operands.slice(-2);
      if (name !== null && typeof name === 'object' && name.kind === 'name') fontName = name.value;
      if (typeof size === 'number') fontSize = Math.max(size, 0);
      return;
    }
    const count = COLOR_COMPONENTS.get(operator);
    if (count === undefined || operands.length < count) return;
    const values = operands.slice(-count).filter((value) => typeof value === 'number');
    if (values.length === count) color = `${values.map(formatNumber).join(' ')} ${operator}`;
  };
  readContentOperators(
    bytes.subarray(0, MAX_DEFAULT_APPEARANCE_BYTES),
    recorder,
    consume,
    createOperatorBudget(MAX_DEFAULT_APPEARANCE_OPERATORS),
  );
  return { fontName, fontSize, color };
}
