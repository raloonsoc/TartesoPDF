import { describe, expect, test } from 'bun:test';
import type { DrawTarget } from '../src/content/draw-target.ts';
import { interpretPage } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { form, type PageSpec, renderSpec, stream } from './page-fixtures.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import { openTextPage } from './text-fixtures.ts';

const TOLERANCE = 1;
const SQUARE = '0 0 1 rg 1 0 0 RG 20 w 20 20 60 60 re';
const GROUP = '/Group << /S /Transparency >>';
const KNOCKOUT_GROUP = '/Group << /S /Transparency /K true >>';
const HALF = '/ca 0.5 /CA 0.5';

function state(entries: string, extra = ''): string {
  return `<< /ExtGState << /GS << ${entries} >> >> ${extra} >>`;
}

function expectColor(
  spec: PageSpec,
  samples: readonly (readonly [number, number, readonly [number, number, number]])[],
): void {
  const { colorAt, problems } = renderSpec(spec);
  expect(problems).toEqual([]);
  for (const [x, y, expected] of samples) {
    const actual = colorAt(x, y);
    for (let channel = 0; channel < 3; channel++) {
      expect(Math.abs((actual[channel] ?? -1) - (expected[channel] ?? 0))).toBeLessThanOrEqual(
        TOLERANCE,
      );
    }
  }
}

describe('rellenar y trazar como un solo objeto', () => {
  for (const operator of ['B', 'B*', 'b', 'b*']) {
    test(`con ${operator} y alfa 0,5, donde el trazo pisa el relleno solo se ve el trazo`, () => {
      expectColor({ content: `/GS gs ${SQUARE} ${operator}`, resources: state(HALF) }, [
        [25, 50, [255, 127, 127]],
        [15, 50, [255, 127, 127]],
        [50, 50, [127, 127, 255]],
      ]);
    });
  }

  test('aplica ca al relleno y CA al trazo dentro del objeto', () => {
    const content =
      '0.941 0.863 0.235 rg 0 0 100 100 re f /GS gs 0.118 0.235 0.784 rg 0.863 0.235 0.353 RG 20 w 20 20 60 60 re B';
    expectColor({ content, resources: state('/ca 0.9 /CA 0.4') }, [
      [25, 50, [232, 156, 72]],
      [50, 50, [51, 76, 186]],
    ]);
  });

  test('un trazo con CA 0 sigue recortando el relleno opaco', () => {
    expectColor({ content: `/GS gs ${SQUARE} B`, resources: state('/CA 0') }, [
      [25, 50, [255, 255, 255]],
      [50, 50, [0, 0, 255]],
    ]);
  });

  test('el modo de fusión se aplica una sola vez, contra lo que había antes', () => {
    const content =
      '0.784 0.784 0.392 rg 0 0 100 100 re f /GS gs 0 1 1 rg 1 0.502 0 RG 20 w 20 20 60 60 re B';
    expectColor({ content, resources: state('/BM /Multiply') }, [
      [25, 50, [200, 100, 0]],
      [50, 50, [0, 200, 100]],
    ]);
  });

  test('la máscara suave se aplica una sola vez', () => {
    const resources = state('/SMask << /S /Luminosity /G 10 0 R >>');
    expectColor(
      {
        content: `/GS gs ${SQUARE} B`,
        resources,
        objects: [
          [
            10,
            form(
              '0.502 g 0 0 100 100 re f',
              '/BBox [0 0 100 100] /Group << /S /Transparency /CS /DeviceGray >>',
            ),
          ],
        ],
      },
      [
        [25, 50, [255, 127, 127]],
        [50, 50, [127, 127, 255]],
      ],
    );
  });

  test('con sobreimpresión y alfas iguales el trazo tapa el relleno', () => {
    expectColor({ content: `/GS gs ${SQUARE} B`, resources: state(`/OP true /OPM 1 ${HALF}`) }, [
      [25, 50, [255, 127, 127]],
      [50, 50, [127, 127, 255]],
    ]);
  });

  test('un trazo con patrón tampoco deja ver el relleno', () => {
    const resources = state(HALF, '/Pattern << /P 10 0 R >>');
    expectColor(
      {
        content: '/GS gs 0 0 1 rg /Pattern CS /P SCN 20 w 20 20 60 60 re B',
        resources,
        objects: [
          [
            10,
            '<< /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0] /N 1 >> >> >>',
          ],
        ],
      },
      [
        [25, 50, [255, 127, 127]],
        [50, 50, [127, 127, 255]],
      ],
    );
  });
});

function groupPage(content: string, group: string, pageContent: string, pageState: string) {
  return {
    content: `${pageContent} /Outer gs /Fm Do`,
    resources: `<< /XObject << /Fm 10 0 R >> /ExtGState << /Outer << ${pageState} >> >> >>`,
    objects: [
      [10, form(content, `/BBox [0 0 100 100] ${group} /Resources ${state(HALF)}`)] as const,
    ],
  };
}

describe('rellenar y trazar dentro de grupos', () => {
  const content = `/GS gs ${SQUARE} B`;

  test('dentro de un grupo no aislado, el trazo compone con lo anterior del grupo', () => {
    expectColor(groupPage(`0 1 0 rg 0 0 100 100 re f ${content}`, GROUP, '', ''), [
      [25, 50, [128, 127, 0]],
      [50, 50, [0, 127, 128]],
    ]);
  });

  test('un grupo que multiplica recupera el color y la forma del objeto', () => {
    const pageContent = '0.502 g 0 0 100 100 re f';
    expectColor(groupPage(content, GROUP, pageContent, '/BM /Multiply'), [[25, 50, [128, 64, 64]]]);
    expectColor(
      groupPage(`0 1 0 rg 0 0 100 100 re f ${content}`, GROUP, pageContent, '/BM /Multiply'),
      [[25, 50, [64, 64, 0]]],
    );
  });

  test('dentro de un grupo knockout el trazo sigue recortando el relleno', () => {
    expectColor(groupPage(content, KNOCKOUT_GROUP, '', ''), [
      [25, 50, [255, 127, 127]],
      [50, 50, [127, 127, 255]],
    ]);
  });
});

function countObjects(content: string): number {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 100 100] /Resources ${state(HALF)} /Contents 4 0 R >>`],
    [4, stream(content)],
  ]);
  const { document, page } = openTextPage(buildClassicPdf(objects, '/Root 1 0 R'));
  let begun = 0;
  let groups = 0;
  const target: DrawTarget = {
    fillPath() {},
    strokePath() {},
    showGlyphs() {},
    drawImage() {},
    beginObject() {
      begun += 1;
    },
    endObject() {},
    beginTransparencyGroup() {
      groups += 1;
    },
    endTransparencyGroup() {},
  };
  interpretPage(document, page, IDENTITY, target);
  expect(groups).toBe(0);
  return begun;
}

describe('coste de los objetos compuestos', () => {
  test('un objeto opaco no crea ningún grupo', () => {
    expect(countObjects(`${SQUARE} B ${SQUARE} b* ${SQUARE} f`)).toBe(0);
  });

  test('un relleno o un trazo sueltos tampoco lo necesitan', () => {
    expect(countObjects(`/GS gs ${SQUARE} f ${SQUARE} S`)).toBe(0);
  });

  test('un objeto translúcido que rellena y traza pide uno', () => {
    expect(countObjects(`/GS gs ${SQUARE} B`)).toBe(1);
  });
});

describe('/BM /Compatible', () => {
  const content = '0.784 0.784 0.392 rg 0 0 100 100 re f /GS gs 1 0.502 0 rg 20 20 60 60 re f';

  test('en una lista vale como Normal y no multiplica', () => {
    expectColor({ content, resources: state('/BM [/Compatible /Multiply]') }, [
      [50, 50, [255, 128, 0]],
    ]);
  });

  test('suelto equivale a Normal sin avisos', () => {
    expectColor({ content, resources: state('/BM /Compatible') }, [[50, 50, [255, 128, 0]]]);
  });
});
