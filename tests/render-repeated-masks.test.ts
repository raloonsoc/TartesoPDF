import { describe, expect, test } from 'bun:test';
import { form, renderSpec, WHITE } from './page-fixtures.ts';

const GROUP = '/Group << /S /Transparency /CS /DeviceGray /I true >>';
const RED_ON_WHITE = [255, 0, 0] as const;

function maskForm(operators: string, resources = '<< >>') {
  return form(operators, `/BBox [0 0 100 100] /Resources ${resources} ${GROUP}`);
}

function maskState(form: number): string {
  return `<< /SMask << /S /Luminosity /G ${form} 0 R >> >>`;
}

describe('una máscara suave que se vuelve a poner', () => {
  test('no se dibuja otra vez, ni con veinte niveles que la repiten dos veces', () => {
    const levels = 20;
    const objects = Array.from({ length: levels }, (_, index) => {
      const last = index + 1 === levels;
      const operators = last
        ? '1 g 0 0 50 100 re f'
        : '1 g /A gs 0 0 100 100 re f /A gs 0 0 100 100 re f';
      const next = `<< /ExtGState << /A ${maskState(11 + index)} >> >>`;
      return [10 + index, maskForm(operators, last ? undefined : next)] as const;
    });
    const page = renderSpec({
      content: '1 0 0 rg /A gs 0 0 100 100 re f',
      resources: `<< /ExtGState << /A ${maskState(10)} >> >>`,
      objects,
    });
    expect(page.problems).toEqual([]);
    expect(page.colorAt(25, 50)).toEqual([...RED_ON_WHITE]);
    expect(page.colorAt(75, 50)).toEqual([...WHITE]);
  });

  test.each([
    ['otra matriz', '/A gs 1 0 0 1 50 0 cm /A gs -50 0 100 100 re f', '1 g 0 0 50 100 re f'],
    ['otro color heredado', '0 g /A gs 1 g /A gs 1 0 0 rg 0 0 100 100 re f', '50 0 50 100 re f'],
  ])('se dibuja de nuevo con %s', (_, content, operators) => {
    const page = renderSpec({
      content: `1 0 0 rg ${content}`,
      resources: `<< /ExtGState << /A ${maskState(10)} >> >>`,
      objects: [[10, maskForm(operators)]],
    });
    expect(page.problems).toEqual([]);
    expect(page.colorAt(25, 50)).toEqual([...WHITE]);
    expect(page.colorAt(75, 50)).toEqual([...RED_ON_WHITE]);
  });

  test('vuelve a ser la suya después de poner otra', () => {
    const page = renderSpec({
      content: '1 0 0 rg /A gs /B gs /A gs 0 0 100 100 re f',
      resources: `<< /ExtGState << /A ${maskState(10)} /B ${maskState(11)} >> >>`,
      objects: [
        [10, maskForm('1 g 0 0 50 100 re f')],
        [11, maskForm('1 g 50 0 50 100 re f')],
      ],
    });
    expect(page.colorAt(25, 50)).toEqual([...RED_ON_WHITE]);
    expect(page.colorAt(75, 50)).toEqual([...WHITE]);
  });
});
