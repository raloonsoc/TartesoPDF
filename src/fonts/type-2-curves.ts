import { FontError } from './font-error.ts';
import { cubicRelative, lineTo, requireArguments, type Type2State } from './type-2-state.ts';

export function handleLine(state: Type2State, operator: 'rlineto' | 'hlineto' | 'vlineto'): void {
  const values = requireArguments(state, operator === 'rlineto' ? 2 : 1);
  if (operator === 'rlineto') {
    if (values.length % 2 !== 0) {
      throw new FontError('rlineto necesita parejas de desplazamientos');
    }
    for (let index = 0; index < values.length; index += 2) {
      lineTo(state, values[index] ?? 0, values[index + 1] ?? 0);
    }
    return;
  }
  let horizontal = operator === 'hlineto';
  for (const value of values) {
    if (horizontal) lineTo(state, value, 0);
    else lineTo(state, 0, value);
    horizontal = !horizontal;
  }
}

export function drawRrcurveto(state: Type2State, values: readonly number[]): void {
  for (let index = 0; index + 5 < values.length; index += 6) {
    cubicRelative(
      state,
      values[index] ?? 0,
      values[index + 1] ?? 0,
      values[index + 2] ?? 0,
      values[index + 3] ?? 0,
      values[index + 4] ?? 0,
      values[index + 5] ?? 0,
    );
  }
}

export function handleCurve(state: Type2State, operator: number): void {
  const values = requireArguments(state, 4);
  switch (operator) {
    case 8: {
      if (values.length % 6 !== 0) throw new FontError('rrcurveto necesita múltiplos de seis');
      drawRrcurveto(state, values);
      return;
    }
    case 24: {
      if (values.length < 8 || (values.length - 2) % 6 !== 0) {
        throw new FontError('rcurveline necesita curvas y una línea final');
      }
      drawRrcurveto(state, values.slice(0, -2));
      lineTo(state, values[values.length - 2] ?? 0, values[values.length - 1] ?? 0);
      return;
    }
    case 25: {
      if (values.length < 8 || (values.length - 6) % 2 !== 0) {
        throw new FontError('rlinecurve necesita líneas y una curva final');
      }
      let index = 0;
      for (; index + 6 < values.length; index += 2) {
        lineTo(state, values[index] ?? 0, values[index + 1] ?? 0);
      }
      drawRrcurveto(state, values.slice(index));
      return;
    }
    case 26: {
      if (values.length % 4 > 1) throw new FontError('vvcurveto necesita grupos de cuatro');
      let index = 0;
      let firstX = 0;
      if (values.length % 4 === 1) {
        firstX = values[0] ?? 0;
        index = 1;
      }
      let first = true;
      for (; index < values.length; index += 4) {
        const dx = first ? firstX : 0;
        first = false;
        cubicRelative(
          state,
          dx,
          values[index] ?? 0,
          values[index + 1] ?? 0,
          values[index + 2] ?? 0,
          0,
          values[index + 3] ?? 0,
        );
      }
      return;
    }
    case 27: {
      if (values.length % 4 > 1) throw new FontError('hhcurveto necesita grupos de cuatro');
      let index = 0;
      let firstY = 0;
      if (values.length % 4 === 1) {
        firstY = values[0] ?? 0;
        index = 1;
      }
      let first = true;
      for (; index < values.length; index += 4) {
        const dy = first ? firstY : 0;
        first = false;
        cubicRelative(
          state,
          values[index] ?? 0,
          dy,
          values[index + 1] ?? 0,
          values[index + 2] ?? 0,
          values[index + 3] ?? 0,
          0,
        );
      }
      return;
    }
    case 30:
    case 31: {
      if (values.length % 4 > 1)
        throw new FontError('hvcurveto/vhcurveto necesita grupos de cuatro');
      let horizontal = operator === 31;
      const extraIndex = values.length % 4 === 1 ? values.length - 1 : -1;
      const groups = Math.floor(values.length / 4);
      for (let group = 0; group < groups; group++) {
        const base = group * 4;
        const last = group === groups - 1;
        const extra = last && extraIndex >= 0 ? (values[extraIndex] ?? 0) : 0;
        if (horizontal) {
          cubicRelative(
            state,
            values[base] ?? 0,
            0,
            values[base + 1] ?? 0,
            values[base + 2] ?? 0,
            last && extraIndex >= 0 ? extra : 0,
            values[base + 3] ?? 0,
          );
        } else {
          cubicRelative(
            state,
            0,
            values[base] ?? 0,
            values[base + 1] ?? 0,
            values[base + 2] ?? 0,
            values[base + 3] ?? 0,
            last && extraIndex >= 0 ? extra : 0,
          );
        }
        horizontal = !horizontal;
      }
      return;
    }
    default:
      throw new FontError(`Operador de curva Type 2 desconocido: ${operator}`);
  }
}

export function handleFlex(state: Type2State, kind: number): void {
  const expected = kind === 0 ? 7 : kind === 1 ? 13 : kind === 2 ? 9 : 11;
  const values = requireArguments(state, expected);
  if (values.length !== expected) {
    throw new FontError(`El operador flex necesita exactamente ${expected} operandos`);
  }
  if (kind === 0) {
    const [dx1, dx2, dy2, dx3, dx4, dx5, dx6] = values;
    cubicRelative(state, dx1 ?? 0, 0, dx2 ?? 0, dy2 ?? 0, dx3 ?? 0, 0);
    cubicRelative(state, dx4 ?? 0, 0, dx5 ?? 0, -(dy2 ?? 0), dx6 ?? 0, 0);
  } else if (kind === 1) {
    cubicRelative(
      state,
      values[0] ?? 0,
      values[1] ?? 0,
      values[2] ?? 0,
      values[3] ?? 0,
      values[4] ?? 0,
      values[5] ?? 0,
    );
    cubicRelative(
      state,
      values[6] ?? 0,
      values[7] ?? 0,
      values[8] ?? 0,
      values[9] ?? 0,
      values[10] ?? 0,
      values[11] ?? 0,
    );
  } else if (kind === 2) {
    const dy1 = values[1] ?? 0;
    const dy2 = values[3] ?? 0;
    const dy5 = values[7] ?? 0;
    cubicRelative(state, values[0] ?? 0, dy1, values[2] ?? 0, dy2, values[4] ?? 0, 0);
    cubicRelative(
      state,
      values[5] ?? 0,
      0,
      values[6] ?? 0,
      dy5,
      values[8] ?? 0,
      -(dy1 + dy2 + dy5),
    );
  } else {
    const sumX =
      (values[0] ?? 0) + (values[2] ?? 0) + (values[4] ?? 0) + (values[6] ?? 0) + (values[8] ?? 0);
    const sumY =
      (values[1] ?? 0) + (values[3] ?? 0) + (values[5] ?? 0) + (values[7] ?? 0) + (values[9] ?? 0);
    const last = values[10] ?? 0;
    const horizontal = Math.abs(sumX) > Math.abs(sumY);
    cubicRelative(
      state,
      values[0] ?? 0,
      values[1] ?? 0,
      values[2] ?? 0,
      values[3] ?? 0,
      values[4] ?? 0,
      values[5] ?? 0,
    );
    cubicRelative(
      state,
      values[6] ?? 0,
      values[7] ?? 0,
      values[8] ?? 0,
      values[9] ?? 0,
      horizontal ? last : -sumX,
      horizontal ? -sumY : last,
    );
  }
}
