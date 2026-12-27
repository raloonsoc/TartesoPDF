import { describe, expect, test } from 'bun:test';
import { BudgetExhaustedError, PageBudget } from '../src/cos/budget.ts';
import { ImageError } from '../src/images/image-error.ts';
import { decodeJpx, type JpxImage } from '../src/images/jpx.ts';
import { fromBase64 } from './ccitt-fixtures.ts';
import {
  box,
  channelDefinitions,
  concatBytes,
  enumeratedColor,
  jp2,
  packHeaders,
  segment,
  uint,
} from './jpx-builder.ts';
import {
  ALL_STYLES,
  BYPASS,
  CAUSAL,
  COLOR,
  CPRL,
  LRCP,
  MARKERS,
  PCRL,
  PREDICTABLE,
  PROGRESSION_CHANGE,
  REGION,
  RESET,
  RLCP,
  RPCL,
  SEGMENTATION,
  SIXTEEN_BITS,
  SUBSAMPLED,
  TERMINATE_ALL,
  TILES,
  UNTRANSFORMED,
} from './jpx-fixtures.ts';

const WIDTH = 40;
const HEIGHT = 32;

function value(x: number, y: number, component: number): number {
  return ((x * 7 + y * 11 + component * 60) ^ (x >> 3)) & 255;
}

function samples(width: number, height: number, components: number, of = value): number[] {
  return Array.from({ length: width * height * components }, (_, index) => {
    const pixel = Math.floor(index / components);
    return of(pixel % width, Math.floor(pixel / width), index % components);
  });
}

function read(image: JpxImage, channels: readonly number[] = image.colors): number[] {
  const output: number[] = [];
  const rows = image.rows(channels);
  for (let row = rows.next(); !row.done; row = rows.next()) output.push(...row.value);
  return output;
}

function codestreamOf(fixture: string): Uint8Array {
  return fromBase64(fixture);
}

const GRAY = samples(WIDTH, HEIGHT, 1);

describe('códec JPEG 2000', () => {
  test.each([
    ['LRCP', LRCP],
    ['RLCP', RLCP],
    ['RPCL', RPCL],
    ['PCRL', PCRL],
    ['CPRL', CPRL],
  ])('reconstruye varias capas y precintos en orden %s', (_order, fixture) => {
    const image = decodeJpx(codestreamOf(fixture));

    expect(image.problem).toBeUndefined();
    expect(read(image)).toEqual(GRAY);
  });

  test.each([
    ['baldosas con la rejilla desplazada', TILES],
    ['paso directo (bypass)', BYPASS],
    ['reinicio de contextos', RESET],
    ['terminación por pasada', TERMINATE_ALL],
    ['contexto causal vertical', CAUSAL],
    ['terminación predecible', PREDICTABLE],
    ['símbolos de segmentación', SEGMENTATION],
    ['todos los estilos de bloque a la vez', ALL_STYLES],
    ['marcadores SOP, EPH, PLT y TLM', MARKERS],
    ['cambios de progresión POC', PROGRESSION_CHANGE],
    ['región de interés RGN', REGION],
  ])('reconstruye sin pérdidas con %s', (_name, fixture) => {
    const image = decodeJpx(codestreamOf(fixture));

    expect(image.problem).toBeUndefined();
    expect([image.width, image.height]).toEqual([WIDTH, HEIGHT]);
    expect(read(image)).toEqual(GRAY);
  });

  test.each(['main', 'tile'] as const)('lee las cabeceras empaquetadas en %s', (place) => {
    const image = decodeJpx(packHeaders(codestreamOf(MARKERS), place));

    expect(image.problem).toBeUndefined();
    expect(read(image)).toEqual(GRAY);
  });

  test('amplía los componentes submuestreados a la rejilla de la imagen', () => {
    const image = decodeJpx(codestreamOf(SUBSAMPLED));
    const decoded = read(image);

    expect([image.width, image.height]).toEqual([WIDTH * 2 - 1, HEIGHT * 2 - 1]);
    expect(decoded[0]).toBe(value(0, 0, 0));
    expect(decoded[image.width * 6 + 10]).toBe(value(5, 3, 0));
    expect(decoded[image.width * 7 + 11]).toBe(value(5, 3, 0));
  });

  test('conserva las muestras de 16 bits', () => {
    const image = decodeJpx(codestreamOf(SIXTEEN_BITS));

    expect(image.depth(image.colors)).toBe(16);
    expect(read(image)).toEqual(samples(24, 16, 1, (x, y) => (x * 1601 + y * 2003) % 65536));
  });

  test.each([
    ['con', COLOR],
    ['sin', UNTRANSFORMED],
  ])('da los colores exactos %s transformada de componentes', (_name, fixture) => {
    const image = decodeJpx(codestreamOf(fixture));

    expect(read(image)).toEqual(samples(16, 12, 3));
  });
});

const GRAY_SPACE = enumeratedColor(17);

describe('contenedor JP2', () => {
  test('tolera cajas desconocidas, longitudes extendidas y longitud cero', () => {
    const codestream = codestreamOf(BYPASS);
    const signature = box('jP  ', [0x0d, 0x0a, 0x87, 0x0a]);
    const extended = concatBytes(uint(1, 4), [0x78, 0x78, 0x78, 0x78], uint(20, 8), [1, 2, 3, 4]);
    const last = concatBytes(uint(0, 4), [0x6a, 0x70, 0x32, 0x63], codestream);

    const image = decodeJpx(
      concatBytes(signature, extended, box('jp2h', GRAY_SPACE), box('uuid', [9]), last),
    );

    expect(image.colorSpace).toBe('gray');
    expect(read(image)).toEqual(GRAY);
  });

  test('aplica la paleta pclr según cmap', () => {
    const palette = box(
      'pclr',
      uint(256, 2),
      [3, 7, 7, 7],
      Array.from({ length: 256 }, (_, index) => [index, 255 - index, 7]).flat(),
    );
    const mapping = box('cmap', [0, 0, 1, 0, 0, 0, 1, 1, 0, 0, 1, 2]);
    const data = jp2(codestreamOf(BYPASS), enumeratedColor(16), palette, mapping);

    const image = decodeJpx(data);
    const raw = decodeJpx(data, undefined, { ownColors: false });

    expect(read(image)).toEqual(GRAY.flatMap((index) => [index, 255 - index, 7]));
    expect(read(raw)).toEqual(GRAY);
  });

  test('ordena los canales y separa la opacidad según cdef', () => {
    const definitions = channelDefinitions([0, 0, 3], [1, 1, 0], [2, 0, 1]);
    const image = decodeJpx(jp2(codestreamOf(UNTRANSFORMED), definitions));

    expect(image.colors).toEqual([2, 0]);
    expect(image.opacity).toEqual({ channel: 1, premultiplied: false });
  });

  test('convierte sYCC a RGB', () => {
    const image = decodeJpx(jp2(codestreamOf(UNTRANSFORMED), enumeratedColor(18)));
    const luma = value(0, 0, 0);
    const blue = value(0, 0, 1) - 128;
    const red = value(0, 0, 2) - 128;
    const clamp = (channel: number) => Math.max(0, Math.min(255, Math.round(channel)));

    expect(read(image).slice(0, 3)).toEqual([
      clamp(luma + 1.402 * red),
      clamp(luma - 0.344136 * blue - 0.714136 * red),
      clamp(luma + 1.772 * blue),
    ]);
  });

  test('deduce el espacio de color de un perfil ICC', () => {
    const profile = Array.from({ length: 24 }, (_, index) => 'CMYK'.charCodeAt(index - 16) || 0);
    const data = jp2(codestreamOf(BYPASS), box('colr', [2, 0, 0], profile));

    expect(decodeJpx(data).colorSpace).toBe('cmyk');
  });
});

type SizeFields = {
  readonly width: number;
  readonly height: number;
  readonly tile?: number;
  readonly components?: number;
};

function forged(size: SizeFields, style = [5, 4, 4, 0, 1], flags = 0, precincts: number[] = []) {
  const components = size.components ?? 1;
  const tile = size.tile ?? Math.max(size.width, size.height);
  return concatBytes(
    [0xff, 0x4f],
    segment(
      0x51,
      uint(0, 2),
      uint(size.width, 4),
      uint(size.height, 4),
      uint(0, 8),
      uint(tile, 4),
      uint(tile, 4),
      uint(0, 8),
      uint(components, 2),
      Array.from({ length: components }, () => [7, 1, 1]).flat(),
    ),
    segment(0x52, [flags, 0, 0, 1, 0], style, precincts),
    segment(0x5c, [0x40], new Array<number>(16).fill(0x40)),
    segment(0x90, uint(0, 2), uint(15, 4), [0, 1]),
    [0xff, 0x93, 0x00, 0xff, 0xd9],
  );
}

describe('JPEG 2000 dañado u hostil', () => {
  test('conserva lo decodificado de un codestream truncado', () => {
    const whole = codestreamOf(RLCP);

    const image = decodeJpx(whole.subarray(0, Math.floor(whole.length * 0.6)));
    const decoded = read(image);

    expect(image.problem).toBeDefined();
    expect(decoded).toHaveLength(WIDTH * HEIGHT);
    const error = decoded.reduce(
      (sum, sample, index) => sum + Math.abs(sample - (GRAY[index] ?? 0)),
      0,
    );
    expect(error / decoded.length).toBeLessThan(64);
  });

  test('anota una cabecera de paquete dañada sin perder la imagen', () => {
    const data = codestreamOf(MARKERS).slice();
    const start = data.findIndex((byte, index) => byte === 0xff && data[index + 1] === 0x93);
    data.fill(0xff, start + 8, start + 40);

    const image = decodeJpx(data);

    expect(image.problem).toBeDefined();
    expect(read(image)).toHaveLength(WIDTH * HEIGHT);
  });

  test('admite cualquier prefijo sin lanzar otra cosa que ImageError', () => {
    const whole = codestreamOf(MARKERS);
    for (let length = 0; length < whole.length; length += 37) {
      try {
        read(decodeJpx(whole.subarray(0, length)));
      } catch (error) {
        expect(error).toBeInstanceOf(ImageError);
      }
    }
  });

  test.each([
    ['una imagen desmesurada', forged({ width: 60_000, height: 60_000 })],
    ['más baldosas de las que caben', forged({ width: 4000, height: 4000, tile: 8 })],
    ['más componentes de los admitidos', forged({ width: 8, height: 8, components: 33 })],
    ['millones de precintos', forged({ width: 6000, height: 6000 }, [0, 4, 4, 0, 1], 1, [0])],
    ['millones de bloques', forged({ width: 20_000, height: 20_000 }, [0, 0, 0, 0, 1])],
    ['coeficientes que no caben', forged({ width: 16_000, height: 16_000 })],
    ['un bloque de código imposible', forged({ width: 8, height: 8 }, [1, 9, 9, 0, 1])],
    ['HTJ2K', forged({ width: 8, height: 8 }, [1, 4, 4, 0x40, 1])],
  ])('rechaza %s antes de reservar', (_name, data) => {
    expect(() => decodeJpx(data)).toThrow(ImageError);
  });

  test('cobra el trabajo poco a poco y deja pasar el fin del presupuesto de la página', () => {
    const charges: number[] = [];
    decodeJpx(codestreamOf(TILES), (units) => charges.push(units));
    const budget = new PageBudget({ maxWork: 1000 });

    expect(charges.length).toBeGreaterThan(50);
    expect(() => decodeJpx(codestreamOf(TILES), budget.chargeWork)).toThrow(BudgetExhaustedError);
  });
});

describe('coste de las estructuras de JPEG 2000', () => {
  test('cobra trabajo por cada baldosa aunque no traiga datos', () => {
    const parts = Array.from({ length: 256 }, (_, index) =>
      concatBytes(segment(0x90, uint(index, 2), uint(14, 4), [0, 1]), [0xff, 0x93]),
    );
    const empty = forged({ width: 256, height: 256, tile: 16, components: 4 });
    const header = empty.subarray(0, empty.length - 17);
    let work = 0;

    decodeJpx(concatBytes(header, ...parts, [0xff, 0xd9]), (units) => {
      work += units;
    });

    expect(work).toBeGreaterThan(256 * 4 * 6 * 1024);
  });
});
