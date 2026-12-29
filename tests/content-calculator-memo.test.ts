import { describe, expect, spyOn, test } from 'bun:test';
import {
  compileCalculatorKernel,
  instantiateCalculatorKernel,
} from '../src/content/calculator-kernel.ts';
import { parseCalculatorProgram } from '../src/content/calculator-program.ts';
import { differences } from './calculator-differential.ts';

const WIDE = [-1e308, 1e308, -1e308, 1e308] as const;
const POINTS = 3000;

function evaluator(source: string): (inputs: readonly [number, number]) => number {
  const program = parseCalculatorProgram(new TextEncoder().encode(source));
  const kernel = compileCalculatorKernel(program, Float64Array.from(WIDE), 1, () => {});
  const instance = instantiateCalculatorKernel(kernel);
  return (inputs) => {
    instance.records.set(inputs, 0);
    instance.run(1);
    return instance.records[2] ?? Number.NaN;
  };
}

describe('funciones trascendentes compiladas', () => {
  test('no vuelve a calcular el logaritmo de un argumento repetido', () => {
    const evaluate = evaluator('{ pop ln }');
    const logarithm = spyOn(Math, 'log');
    try {
      const results = [30, 30, 45, 30].map((x) => evaluate([x, 0]));
      expect(logarithm).toHaveBeenCalledTimes(2);
      expect(results[3]).toBe(results[0] ?? Number.NaN);
    } finally {
      logarithm.mockRestore();
    }
  });

  test.each(['sin', 'cos', 'ln', 'log'])(
    '«%s» da el mismo color que el intérprete con argumentos repetidos y distintos',
    (name) => {
      const special = [0, -0, 1, -1, 90, 1e-320, 1e300, 4.9e-324, 2 ** 32, 1 + 2 ** -52];
      const batch = Array.from({ length: POINTS }, (_, index) => {
        const x = index % 3 === 0 ? (special[index % special.length] ?? 0) : (index % 700) * 0.37;
        const y = special[(index >> 2) % special.length] ?? 0;
        return [x, y];
      });
      const source = `{ ${name} exch ${name} exch 2 copy add ${name} }`;

      expect(differences(source, [...WIDE], 3, batch)).toEqual([]);
    },
  );
});
