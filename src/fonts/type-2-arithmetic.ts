import { FontError } from './font-error.ts';
import { pop, push, type Type2State } from './type-2-state.ts';

const MAX_TRANSIENT_ARRAY = 32;

function transientIndex(index: number): number {
  if (!Number.isInteger(index) || index < 0 || index >= MAX_TRANSIENT_ARRAY) {
    throw new FontError(`Índice del array transitorio fuera de rango: ${index}`);
  }
  return index;
}

export function handleType2Arithmetic(state: Type2State, operator: number): void {
  switch (operator) {
    case 0:
      state.stack.length = 0;
      return;
    case 1:
    case 2:
      state.stack.length = 0;
      return;
    case 3: {
      const b = pop(state);
      const a = pop(state);
      push(state, a !== 0 && b !== 0 ? 1 : 0);
      return;
    }
    case 4: {
      const b = pop(state);
      const a = pop(state);
      push(state, a !== 0 || b !== 0 ? 1 : 0);
      return;
    }
    case 5: {
      const value = pop(state);
      push(state, value === 0 ? 1 : 0);
      return;
    }
    case 8: {
      const index = transientIndex(pop(state));
      state.transient[index] = pop(state);
      return;
    }
    case 9:
      push(state, Math.abs(pop(state)));
      return;
    case 10: {
      const b = pop(state);
      const a = pop(state);
      push(state, a + b);
      return;
    }
    case 11: {
      const b = pop(state);
      const a = pop(state);
      push(state, a - b);
      return;
    }
    case 12: {
      const b = pop(state);
      const a = pop(state);
      if (b === 0) throw new FontError('División por cero en la charstring');
      push(state, a / b);
      return;
    }
    case 13: {
      const index = transientIndex(pop(state));
      push(state, state.transient[index] ?? 0);
      return;
    }
    case 14:
      push(state, -pop(state));
      return;
    case 15: {
      const b = pop(state);
      const a = pop(state);
      push(state, a === b ? 1 : 0);
      return;
    }
    case 18:
      pop(state);
      return;
    case 20: {
      const index = transientIndex(pop(state));
      state.transient[index] = pop(state);
      return;
    }
    case 21: {
      const index = transientIndex(pop(state));
      push(state, state.transient[index] ?? 0);
      return;
    }
    case 22: {
      const v2 = pop(state);
      const v1 = pop(state);
      const s2 = pop(state);
      const s1 = pop(state);
      push(state, s1 <= s2 ? v1 : v2);
      return;
    }
    case 23:
      state.randomState = (state.randomState * 1103515245 + 12345) & 0x7fffffff;
      push(state, state.randomState / 0x80000000);
      return;
    case 24: {
      const b = pop(state);
      const a = pop(state);
      push(state, a * b);
      return;
    }
    case 26: {
      const value = pop(state);
      if (value < 0) throw new FontError('Raíz cuadrada de un número negativo en la charstring');
      push(state, Math.sqrt(value));
      return;
    }
    case 27: {
      const value = pop(state);
      push(state, value);
      push(state, value);
      return;
    }
    case 28: {
      const b = pop(state);
      const a = pop(state);
      push(state, b);
      push(state, a);
      return;
    }
    case 29: {
      const index = pop(state);
      if (!Number.isInteger(index) || index < 0 || index >= state.stack.length) {
        throw new FontError(`Índice inválido para index: ${index}`);
      }
      push(state, state.stack[state.stack.length - 1 - index] ?? 0);
      return;
    }
    case 30: {
      const shift = pop(state);
      const count = pop(state);
      if (!Number.isInteger(count) || count < 0 || count > state.stack.length) {
        throw new FontError(`Recuento inválido para roll: ${count}`);
      }
      if (!Number.isInteger(shift))
        throw new FontError(`Desplazamiento inválido para roll: ${shift}`);
      if (count > 0) {
        const start = state.stack.length - count;
        const items = state.stack.splice(start, count);
        const normalized = ((shift % count) + count) % count;
        for (let index = 0; index < count; index++) {
          const source = (index - normalized + count) % count;
          state.stack.push(items[source] ?? 0);
        }
      }
      return;
    }
    default:
      throw new FontError(`Operador aritmético Type 2 desconocido: 12 ${operator}`);
  }
}
