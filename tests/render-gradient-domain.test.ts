import { expect, test } from 'bun:test';
import { renderSpec } from './page-fixtures.ts';

const FUNCTION = '<< /FunctionType 2 /Domain [0 2.936] /C0 [1 0 0] /C1 [0 0 1] /N 1 >>';

function expectNear(actual: readonly number[], expected: readonly number[]): void {
  for (const [channel, value] of expected.entries()) {
    expect(Math.abs((actual[channel] ?? -1) - value)).toBeLessThanOrEqual(2);
  }
}

function renderShading(geometry: string) {
  return renderSpec({
    content: '/S sh',
    resources: `<< /Shading << /S << ${geometry} /ColorSpace /DeviceRGB /Extend [true true] /Function ${FUNCTION} >> >> >>`,
  });
}

test('un degradado axial alcanza C1 aunque el /Domain de su función pase de 1', () => {
  const { colorAt, problems } = renderShading('/ShadingType 2 /Coords [0 0 100 0]');
  expect(problems).toEqual([]);
  expectNear(colorAt(49, 50), [129, 0, 126]);
  expectNear(colorAt(99, 50), [1, 0, 254]);
});

test('un degradado radial alcanza C1 aunque el /Domain de su función pase de 1', () => {
  const { colorAt, problems } = renderShading('/ShadingType 3 /Coords [50 50 0 50 50 40]');
  expect(problems).toEqual([]);
  expectNear(colorAt(69, 50), [130, 0, 125]);
  expectNear(colorAt(95, 50), [0, 0, 255]);
});
