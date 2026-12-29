import { describe, expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import type { Surface } from '../src/raster/surface.ts';
import { openDocument } from '../src/render/open-document.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const BACKGROUND = '0 0 1 rg 0 0 40 40 re f';
const FULL_PAGE = `${BACKGROUND} 1 0 0 rg q 40 0 0 40 0 0 cm /Im Do Q`;
const RED = [255, 0, 0] as const;
const GREEN = [0, 255, 0] as const;
const BLUE = [0, 0, 255] as const;
const HALF_RED = [128, 0, 127] as const;

type Scene = {
  readonly image?: string;
  readonly data?: Uint8Array;
  readonly content?: string;
  readonly resources?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

function render(scene: Scene) {
  const image = scene.image ?? '/Width 2 /Height 1 /ImageMask true';
  const objects = new Map<number, PdfFixture>([
    [1, CATALOG],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [
      3,
      `<< /Type /Page /MediaBox [0 0 40 40] /Resources << /XObject << /Im 4 0 R >> ${scene.resources ?? ''} >> /Contents 9 0 R >>`,
    ],
    [
      4,
      {
        dictionary: `/Type /XObject /Subtype /Image ${image}`,
        data: scene.data ?? Uint8Array.of(0b01000000),
      },
    ],
    [9, { dictionary: '', data: encoder.encode(scene.content ?? FULL_PAGE) }],
  ]);
  for (const [number, object] of scene.objects ?? []) objects.set(number, object);
  return openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, 40);
}

function expectColor(
  surface: Surface,
  x: number,
  y: number,
  color: readonly [number, number, number],
): void {
  const offset = (y * surface.width + x) * 4;
  for (const [channel, expected] of color.entries()) {
    expect(Math.abs((surface.pixels[offset + channel] ?? -1) - expected)).toBeLessThanOrEqual(1);
  }
}

function maskObject(dictionary: string, data: Uint8Array): PdfFixture {
  return { dictionary: `/Type /XObject /Subtype /Image ${dictionary}`, data };
}

describe('Máscaras de imagen de un bit', () => {
  test('el 0 pinta con el color de relleno y el 1 deja ver el fondo', () => {
    const { surface, problemCount } = render({});
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
  });

  test('/Decode [1 0] intercambia el píxel pintado y el transparente', () => {
    const { surface, problemCount } = render({
      image: '/Width 2 /Height 1 /ImageMask true /BitsPerComponent 1 /Decode [1 0]',
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, BLUE);
    expectColor(surface, 30, 20, RED);
  });

  test('usa como color un patrón de mosaico', () => {
    const { surface, problemCount } = render({
      content: `${BACKGROUND} /Pattern cs /P scn q 40 0 0 40 0 0 cm /Im Do Q`,
      resources: '/Pattern << /P 10 0 R >>',
      objects: [
        [
          10,
          {
            dictionary:
              '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10',
            data: encoder.encode('0 1 0 rg 0 0 10 10 re f'),
          },
        ],
      ],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, GREEN);
    expectColor(surface, 30, 20, BLUE);
  });

  test('usa como color un patrón de sombreado', () => {
    const { surface, problemCount } = render({
      content: `${BACKGROUND} /Pattern cs /P scn q 40 0 0 40 0 0 cm /Im Do Q`,
      resources:
        '/Pattern << /P << /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 40 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [0 1 0] /C1 [0 1 0] /N 1 >> >> >> >>',
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, GREEN);
    expectColor(surface, 30, 20, BLUE);
  });

  test('respeta el alfa y el recorte del estado gráfico', () => {
    const { surface, problemCount } = render({
      content: `${BACKGROUND} 1 0 0 rg /GS gs 0 0 40 20 re W n q 40 0 0 40 0 0 cm /Im Do Q`,
      resources: '/ExtGState << /GS << /ca 0.5 >> >>',
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 30, HALF_RED);
    expectColor(surface, 10, 10, BLUE);
  });

  test('respeta la máscara suave del estado gráfico', () => {
    const { surface, problemCount } = render({
      content: `${BACKGROUND} 1 0 0 rg /GS gs q 40 0 0 40 0 0 cm /Im Do Q`,
      resources: '/ExtGState << /GS << /SMask << /S /Alpha /G 10 0 R >> >> >>',
      objects: [
        [
          10,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency /CS /DeviceGray >>',
            data: encoder.encode('0 g 0 0 40 20 re f'),
          },
        ],
      ],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 30, RED);
    expectColor(surface, 10, 10, BLUE);
  });

  test('respeta el modo de fusión', () => {
    const { surface, problemCount } = render({
      content: `${BACKGROUND} 1 0 0 rg /GS gs q 40 0 0 40 0 0 cm /Im Do Q`,
      resources: '/ExtGState << /GS << /BM /Screen >> >>',
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, [255, 0, 255]);
  });

  test('al reducirla promedia la cobertura', () => {
    const { surface, problemCount } = render({
      image: '/Width 4 /Height 4 /ImageMask true',
      data: Uint8Array.of(0b01010000, 0b10100000, 0b01010000, 0b10100000),
      content: `${BACKGROUND} 1 0 0 rg q 2 0 0 2 0 0 cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 0, 38, [128, 0, 128]);
    expectColor(surface, 1, 39, [128, 0, 128]);
    expectColor(surface, 2, 39, BLUE);
  });

  test('una máscara de 1×1 pinta un rectángulo', () => {
    const { surface, problemCount } = render({
      image: '/Width 1 /Height 1 /ImageMask true',
      data: Uint8Array.of(0),
      content: `${BACKGROUND} 1 0 0 rg q 20 0 0 10 10 10 cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 29, 29, RED);
    expectColor(surface, 9, 25, BLUE);
    expectColor(surface, 20, 19, BLUE);
  });

  test('se dibuja girada', () => {
    const { surface, problemCount } = render({
      image: '/Width 1 /Height 1 /ImageMask true',
      data: Uint8Array.of(0),
      content: `${BACKGROUND} 1 0 0 rg q 20 20 -20 20 20 0 cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 20, 20, RED);
    expectColor(surface, 2, 2, BLUE);
  });

  test('truncada dibuja las muestras que tiene', () => {
    const { surface, problemCount } = render({
      image: '/Width 8 /Height 2 /ImageMask true',
      data: Uint8Array.of(0),
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 20, 10, RED);
    expectColor(surface, 20, 30, BLUE);
  });

  test('se dibuja como imagen en línea con /IM', () => {
    const { surface, problemCount } = render({
      content: `${BACKGROUND} 1 0 0 rg q 40 0 0 40 0 0 cm BI /W 2 /H 1 /IM true /F /AHx ID 40> EI Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
  });

  test('con más de un bit por componente cuesta solo la imagen', () => {
    const image = '/Width 2 /Height 1 /ImageMask true /BitsPerComponent';
    expectColor(render({ image: `${image} 1` }).surface, 10, 20, RED);

    const { surface, problems } = render({ image: `${image} 8` });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/BitsPerComponent 1');
    expectColor(surface, 10, 20, BLUE);
  });
});

describe('Máscara por rango de color', () => {
  const RGB = '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8';
  const RED_GREEN = Uint8Array.of(255, 0, 0, 0, 255, 0);

  test('deja ver el fondo en los píxeles cuyas muestras caen en el rango', () => {
    const { surface, problemCount } = render({
      image: `${RGB} /Mask [0 10 250 255 0 10]`,
      data: RED_GREEN,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
  });

  test('compara las muestras anteriores a /Decode', () => {
    const { surface, problemCount } = render({
      image: `${RGB} /Decode [1 0 1 0 1 0] /Mask [0 0 255 255 0 0]`,
      data: RED_GREEN,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, [0, 255, 255]);
    expectColor(surface, 30, 20, BLUE);
  });

  test('compara el índice en Indexed', () => {
    const { surface, problemCount } = render({
      image:
        '/Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 1 <FF000000FF00>] /Mask [1 1]',
      data: Uint8Array.of(0, 1),
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
  });

  test('compara muestras de 4 y de 16 bits sin escalar', () => {
    const narrow = render({
      image: '/Width 2 /Height 1 /BitsPerComponent 4 /ColorSpace /DeviceGray /Mask [10 10]',
      data: Uint8Array.of(0x5a),
    });
    expectColor(narrow.surface, 10, 20, [85, 85, 85]);
    expectColor(narrow.surface, 30, 20, BLUE);

    const wide = render({
      image: '/Width 2 /Height 1 /BitsPerComponent 16 /ColorSpace /DeviceGray /Mask [256 256]',
      data: Uint8Array.of(1, 0, 1, 1),
    });
    expectColor(wide.surface, 10, 20, BLUE);
    expectColor(wide.surface, 30, 20, [1, 1, 1]);
  });

  test('el color enmascarado no contamina al promediar', () => {
    const { surface, problemCount } = render({
      image: `${RGB} /Mask [0 0 255 255 0 0]`,
      data: RED_GREEN,
      content: `${BACKGROUND} q 1 0 0 1 0 0 cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 0, 39, [128, 0, 128]);
  });

  test('se ignora cuando la imagen tiene /SMask', () => {
    const { surface, problemCount } = render({
      image: `${RGB} /Mask [0 0 255 255 0 0] /SMask 5 0 R`,
      data: RED_GREEN,
      objects: [
        [
          5,
          maskObject(
            '/Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
            Uint8Array.of(255, 255),
          ),
        ],
      ],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, GREEN);
  });

  test('con un número de entradas incorrecto cuesta solo la imagen', () => {
    const valid = render({ image: `${RGB} /Mask [0 0 255 255 0 0]`, data: RED_GREEN });
    expectColor(valid.surface, 10, 20, RED);

    const { surface, problems } = render({ image: `${RGB} /Mask [0 0]`, data: RED_GREEN });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('dos entradas por componente');
    expectColor(surface, 10, 20, BLUE);
  });
});

describe('/SMask y /Mask a la vez', () => {
  test.each([
    ['un /Mask válido', '/Width 1 /Height 1 /ImageMask true'],
    ['un /Mask roto', '/Width 1 /Height 1'],
  ])('con %s solo se aplica /SMask', (_name, stencil) => {
    const { surface, problemCount } = render({
      image:
        '/Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 5 0 R /Mask 6 0 R',
      data: Uint8Array.of(0),
      objects: [
        [
          5,
          maskObject(
            '/Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
            Uint8Array.of(255),
          ),
        ],
        [6, maskObject(stencil, Uint8Array.of(0x80))],
      ],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 20, 20, [0, 0, 0]);
  });
});

describe('/Mask explícita', () => {
  test('ignora /ColorSpace y /Mask en su diccionario', () => {
    const { surface, problemCount } = render({
      image: '/Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Mask 5 0 R',
      data: Uint8Array.of(0, 0),
      objects: [
        [
          5,
          maskObject(
            '/Width 2 /Height 1 /ImageMask true /ColorSpace /DeviceGray /Mask 5 0 R',
            Uint8Array.of(0b01000000),
          ),
        ],
      ],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, [0, 0, 0]);
    expectColor(surface, 30, 20, BLUE);
  });
});

describe('Máscaras de tamaño distinto al de la imagen', () => {
  const GRAY = '/ColorSpace /DeviceGray /BitsPerComponent 8';

  test('una /SMask mayor conserva su detalle', () => {
    const column = [255, 0, 0, 0];
    const { surface, problemCount } = render({
      image: '/Width 2 /Height 2 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R',
      data: Uint8Array.of(255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0),
      objects: [
        [
          5,
          maskObject(
            `/Width 4 /Height 4 ${GRAY}`,
            Uint8Array.from([...column, ...column, ...column, ...column]),
          ),
        ],
      ],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 5, 5, RED);
    expectColor(surface, 5, 35, RED);
    expectColor(surface, 15, 20, BLUE);
  });

  test('una /SMask menor no rebaja la resolución de la imagen', () => {
    const { surface, problemCount } = render({
      image: '/Width 4 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 5 0 R',
      data: Uint8Array.of(255, 0, 0, 0, 255, 0, 255, 0, 0, 0, 255, 0),
      objects: [[5, maskObject(`/Width 2 /Height 1 ${GRAY}`, Uint8Array.of(255, 0))]],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 5, 20, RED);
    expectColor(surface, 15, 20, GREEN);
    expectColor(surface, 25, 20, BLUE);
    expectColor(surface, 35, 20, BLUE);
  });

  test('un /Mask stream mayor conserva su detalle sobre una imagen Indexed', () => {
    const { surface, problemCount } = render({
      image:
        '/Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/Indexed /DeviceRGB 0 <FF0000>] /Mask 5 0 R',
      data: Uint8Array.of(0),
      objects: [[5, maskObject('/Width 2 /Height 1 /ImageMask true', Uint8Array.of(0b01000000))]],
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
  });

  const THREE_BY_ONE = '/Width 3 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8';

  function softMasked(image: string, data: Uint8Array, mask: string, alpha: Uint8Array) {
    return {
      image: `${image} /SMask 5 0 R`,
      data,
      objects: [[5, maskObject(`${mask} ${GRAY}`, alpha)]],
    } as const;
  }

  test('cada borde queda donde lo pone su propia rejilla', () => {
    const { surface, problemCount } = render(
      softMasked(THREE_BY_ONE, new Uint8Array(9), '/Width 2 /Height 1', Uint8Array.of(255, 0)),
    );
    expect(problemCount).toBe(0);
    expectColor(surface, 19, 20, [0, 0, 0]);
    expectColor(surface, 20, 20, BLUE);
  });

  test('una máscara uniforme de otra proporción no mueve las columnas', () => {
    const black = [0, 0, 0];
    const white = [255, 255, 255];
    const row = [...black, ...white];
    const { surface, problemCount } = render(
      softMasked(
        '/Width 2 /Height 3 /ColorSpace /DeviceRGB /BitsPerComponent 8',
        Uint8Array.from([...row, ...row, ...row]),
        '/Width 3 /Height 2',
        new Uint8Array(6).fill(255),
      ),
    );
    expect(problemCount).toBe(0);
    expectColor(surface, 15, 20, [0, 0, 0]);
    expectColor(surface, 19, 5, [0, 0, 0]);
    expectColor(surface, 20, 35, [255, 255, 255]);
  });

  test('al reducir promedia el color ponderado por el alfa', () => {
    const { surface, problemCount } = render({
      ...softMasked(
        '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
        Uint8Array.of(255, 0, 0, 0, 255, 0),
        '/Width 3 /Height 1',
        Uint8Array.of(255, 255, 0),
      ),
      content: `${BACKGROUND} q 1 0 0 1 0 0 cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 0, 39, [128, 43, 85]);
  });

  test('los píxeles ocultos no tiñen el borde al reducir', () => {
    const { surface, problemCount } = render({
      ...softMasked(
        '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
        Uint8Array.of(255, 0, 0, 0, 255, 0),
        '/Width 4 /Height 1',
        Uint8Array.of(255, 255, 0, 0),
      ),
      content: `${BACKGROUND} q 1 0 0 1 0 0 cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, 0, 39, [128, 0, 128]);
  });

  test.each([
    ['girada un cuarto de vuelta', '0 40 -40 0 40 0', [20, 21], [20, 19]],
    ['reflejada', '-40 0 0 40 40 0', [20, 20], [19, 20]],
    ['inclinada', '40 0 20 40 0 0', [28, 20], [31, 20]],
  ] as const)('respeta las dos rejillas con la imagen %s', (_name, matrix, black, blue) => {
    const { surface, problemCount } = render({
      ...softMasked(THREE_BY_ONE, new Uint8Array(9), '/Width 2 /Height 1', Uint8Array.of(255, 0)),
      content: `${BACKGROUND} q ${matrix} cm /Im Do Q`,
    });
    expect(problemCount).toBe(0);
    expectColor(surface, black[0], black[1], [0, 0, 0]);
    expectColor(surface, blue[0], blue[1], BLUE);
  });

  test('dos rejillas cruzadas enormes agotan el dibujo sin reservar su producto', () => {
    const { surface, problems } = render(
      softMasked(
        '/Width 65535 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
        new Uint8Array(65535),
        '/Width 1 /Height 65535',
        new Uint8Array(65535).fill(200),
      ),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('dibujo de imagen');
    expectColor(surface, 10, 20, BLUE);
  });
});

describe('/SMask en una máscara de imagen', () => {
  const GRAY = '/ColorSpace /DeviceGray /BitsPerComponent 8';
  const stencil = '/Width 2 /Height 1 /ImageMask true /SMask 5 0 R';

  test('la plantilla deja ver el fondo donde la máscara es transparente', () => {
    const { surface } = render({
      image: stencil,
      data: Uint8Array.of(0),
      objects: [[5, maskObject(`/Width 2 /Height 1 ${GRAY}`, Uint8Array.of(0, 255))]],
    });
    expectColor(surface, 10, 20, BLUE);
    expectColor(surface, 30, 20, RED);
  });

  test('la opacidad de la máscara se combina con la forma de la plantilla', () => {
    const { surface } = render({
      image: stencil,
      objects: [[5, maskObject(`/Width 2 /Height 1 ${GRAY}`, Uint8Array.of(128, 128))]],
    });
    expectColor(surface, 10, 20, HALF_RED);
    expectColor(surface, 30, 20, BLUE);
  });

  test('una máscara de otro tamaño conserva las dos rejillas', () => {
    const { surface } = render({
      image: stencil,
      objects: [[5, maskObject(`/Width 1 /Height 2 ${GRAY}`, Uint8Array.of(255, 0))]],
    });
    expectColor(surface, 10, 10, RED);
    expectColor(surface, 30, 10, BLUE);
    expectColor(surface, 10, 30, BLUE);
  });

  test('girada también respeta la máscara', () => {
    const { surface } = render({
      image: stencil,
      data: Uint8Array.of(0),
      content: `${BACKGROUND} 1 0 0 rg q 0 40 -40 0 40 0 cm /Im Do Q`,
      objects: [[5, maskObject(`/Width 2 /Height 1 ${GRAY}`, Uint8Array.of(0, 255))]],
    });
    expectColor(surface, 20, 30, BLUE);
    expectColor(surface, 20, 10, RED);
  });

  test('con un patrón como color', () => {
    const { surface } = render({
      image: stencil,
      data: Uint8Array.of(0),
      content: `${BACKGROUND} /Pattern cs /P scn q 40 0 0 40 0 0 cm /Im Do Q`,
      resources:
        '/Pattern << /P << /PatternType 2 /Shading << /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 40 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [0 1 0] /C1 [0 1 0] /N 1 >> >> >> >>',
      objects: [[5, maskObject(`/Width 2 /Height 1 ${GRAY}`, Uint8Array.of(0, 255))]],
    });
    expectColor(surface, 10, 20, BLUE);
    expectColor(surface, 30, 20, GREEN);
  });

  test('sustituye a la máscara suave del estado gráfico', () => {
    const { surface } = render({
      image: stencil,
      data: Uint8Array.of(0),
      content: `${BACKGROUND} /G gs 1 0 0 rg q 40 0 0 40 0 0 cm /Im Do Q`,
      resources: '/ExtGState << /G << /SMask << /S /Alpha /G 6 0 R >> >> >>',
      objects: [
        [5, maskObject(`/Width 2 /Height 1 ${GRAY}`, Uint8Array.of(255, 255))],
        [
          6,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency >>',
            data: new Uint8Array(0),
          },
        ],
      ],
    });
    expectColor(surface, 10, 20, RED);
  });
});

test('un /Mask con su propio /SMask no hace desaparecer la imagen', () => {
  const { surface, problems } = render({
    image: '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Mask 5 0 R',
    data: Uint8Array.of(255, 0, 0, 255, 0, 0),
    objects: [
      [5, maskObject('/Width 2 /Height 1 /ImageMask true /SMask 6 0 R', Uint8Array.of(0b01000000))],
      [
        6,
        maskObject(
          '/Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
          Uint8Array.of(0),
        ),
      ],
    ],
  });
  expectColor(surface, 10, 20, RED);
  expectColor(surface, 30, 20, BLUE);
  expect(problems).toEqual(['/Mask de imagen: se ignora su /SMask']);
});

describe('un /SMask nulo en una imagen es como no tenerlo (§7.3.9)', () => {
  test.each([
    ['nulo', '/SMask null', []],
    ['que apunta a un objeto inexistente', '/SMask 99 0 R', []],
    ['que apunta a un objeto nulo', '/SMask 5 0 R', [[5, 'null']] as const],
  ] as const)('una plantilla con un /SMask %s se pinta sin avisos', (_, entry, objects) => {
    const { surface, problems } = render({
      image: `/Width 2 /Height 1 /ImageMask true ${entry}`,
      data: Uint8Array.of(0),
      objects,
    });
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, RED);
    expect(problems).toEqual([]);
  });

  const rgb = '/Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8';
  const reds = Uint8Array.of(255, 0, 0, 255, 0, 0);

  test('una imagen RGB con /SMask nulo se dibuja', () => {
    const { surface, problems } = render({ image: `${rgb} /SMask 99 0 R`, data: reds });
    expectColor(surface, 10, 20, RED);
    expect(problems).toEqual([]);
  });

  test('con /SMask nulo rige /Mask', () => {
    const { surface } = render({
      image: `${rgb} /SMask null /Mask 5 0 R`,
      data: reds,
      objects: [[5, maskObject('/Width 2 /Height 1 /ImageMask true', Uint8Array.of(0b01000000))]],
    });
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
  });

  test('una /SMask cuyo propio /SMask es nulo sigue valiendo', () => {
    const { surface, problems } = render({
      image: `${rgb} /SMask 5 0 R`,
      data: reds,
      objects: [
        [
          5,
          maskObject(
            '/Width 2 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /SMask null',
            Uint8Array.of(255, 0),
          ),
        ],
      ],
    });
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, BLUE);
    expect(problems).toEqual([]);
  });

  test('un /Mask cuyo /SMask es nulo no avisa', () => {
    const { problems } = render({
      image: `${rgb} /Mask 5 0 R`,
      data: reds,
      objects: [
        [5, maskObject('/Width 2 /Height 1 /ImageMask true /SMask 99 0 R', Uint8Array.of(0))],
      ],
    });
    expect(problems).toEqual([]);
  });
});

describe('un /SMask roto cuesta la máscara y no la plantilla', () => {
  const gray = '/ColorSpace /DeviceGray /BitsPerComponent 8';

  test.each([
    ['en DeviceRGB', '/Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8', 3],
    ['truncado', `/Width 1 /Height 2 ${gray}`, 1],
    ['sin ningún dato', `/Width 2 /Height 1 ${gray}`, 0],
    ['que es otra ImageMask', '/Width 1 /Height 1 /ImageMask true', 1],
    ['con /Matte de otro tamaño', `/Width 2 /Height 1 ${gray} /Matte [1 0 0]`, 2],
    ['demasiado grande', `/Width 60000 /Height 60000 ${gray}`, 1],
  ])('%s', (_, dictionary, length) => {
    const { surface, problems } = render({
      image: '/Width 2 /Height 1 /ImageMask true /SMask 5 0 R',
      data: Uint8Array.of(0),
      objects: [[5, maskObject(dictionary, new Uint8Array(length))]],
    });
    expectColor(surface, 10, 20, RED);
    expectColor(surface, 30, 20, RED);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('/SMask');
  });

  test('autorreferente', () => {
    const { surface, problems } = render({
      image: '/Width 2 /Height 1 /ImageMask true /SMask 4 0 R',
      data: Uint8Array.of(0),
    });
    expectColor(surface, 10, 20, RED);
    expect(problems).toHaveLength(1);
  });

  test('y rige entonces la máscara suave del estado gráfico', () => {
    const { surface } = render({
      image: '/Width 2 /Height 1 /ImageMask true /SMask 4 0 R',
      data: Uint8Array.of(0),
      content: `${BACKGROUND} /G gs 1 0 0 rg q 40 0 0 40 0 0 cm /Im Do Q`,
      resources: '/ExtGState << /G << /SMask << /S /Alpha /G 6 0 R >> >> >>',
      objects: [
        [
          6,
          {
            dictionary:
              '/Type /XObject /Subtype /Form /BBox [0 0 40 40] /Group << /S /Transparency >>',
            data: new Uint8Array(0),
          },
        ],
      ],
    });
    expectColor(surface, 10, 20, BLUE);
  });
});

describe('una /SMask que no cabe en memoria cuesta solo la máscara', () => {
  const HUGE_SIDE = 16_384;
  const deflated = (length: number) => ({
    filter: '/Filter /FlateDecode',
    data: new Uint8Array(deflateSync(new Uint8Array(length))),
  });

  test('cuando la plantilla y la máscara superan el búfer de dibujo', () => {
    const { filter, data } = deflated((HUGE_SIDE / 8) * HUGE_SIDE);

    const { surface, problems } = render({
      image: `/Width ${HUGE_SIDE} /Height ${HUGE_SIDE} /ImageMask true /SMask 5 0 R ${filter}`,
      data,
      objects: [
        [
          5,
          maskObject(
            '/Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8',
            Uint8Array.of(255),
          ),
        ],
      ],
    });

    expectColor(surface, 20, 20, RED);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('sin su /SMask');
  });

  test('cuando la máscara descomprimida supera el tope de un stream', () => {
    const { filter, data } = deflated(HUGE_SIDE * (HUGE_SIDE + 1));

    const { surface, problems } = render({
      image: '/Width 2 /Height 1 /ImageMask true /SMask 5 0 R',
      data: Uint8Array.of(0),
      objects: [
        [
          5,
          maskObject(
            `/Width ${HUGE_SIDE} /Height ${HUGE_SIDE + 1} /ColorSpace /DeviceGray /BitsPerComponent 8 ${filter}`,
            data,
          ),
        ],
      ],
    });

    expectColor(surface, 20, 20, RED);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('sin su /SMask');
  });
});
