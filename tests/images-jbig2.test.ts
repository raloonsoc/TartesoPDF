import { describe, expect, test } from 'bun:test';
import { ArithmeticDecoder } from '../src/images/jbig2-arithmetic.ts';
import { decodeJbig2 } from '../src/images/jbig2.ts';
import { fromBase64, NOISE_G4, packRows } from './ccitt-fixtures.ts';
import { ANNEX_H_DATASTREAM, ANNEX_H_PAGE, ANNEX_H_TEXT } from './jbig2-annex-h.ts';
import { ArithmeticEncoder, type Contexts, encodeMmr } from './jbig2-coders.ts';
import { DRAWING, expectDrawing, HEIGHT, WIDTH } from './jbig2-drawing.ts';
import {
  atBytes,
  blank,
  crop,
  encodeRefinement,
  type GenericOptions,
  pixel,
  type RefinementOptions,
  type Rows,
} from './jbig2-fixtures.ts';
import {
  AND,
  END_OF_STRIPE,
  GENERIC,
  generic,
  INTERMEDIATE_GENERIC,
  INTERMEDIATE_REFINEMENT,
  OR,
  pageSegment,
  REFINEMENT,
  regionInfo,
  REPLACE,
  type Segment,
  segments,
  u32,
  XNOR,
  XOR,
} from './jbig2-segments.ts';

const PAGE = pageSegment(WIDTH, HEIGHT);
const SEQUENCE_PLAIN = '00020051000000c00352872aaaaaaaaa82c02000fcd79ef6bf7fed904f46a3bf';
const SEQUENCE_CODED = '84c73bfce1a1430402200000410dbb86f4317fff88ff37471adb6adfffac';

function mmrGeneric(rows: Rows, x = 0, y = 0, operator = OR): number[] {
  return [...regionInfo(rows, x, y, operator), 1, ...encodeMmr(rows)];
}

function refinement(
  rows: Rows,
  reference: Rows,
  options: RefinementOptions,
  operator = REPLACE,
): number[] {
  const encoder = new ArithmeticEncoder();
  encodeRefinement(encoder, new Map(), rows, reference, options);
  const adaptive = options.adaptive ?? [
    [-1, -1],
    [-1, -1],
  ];
  return [
    ...regionInfo(rows, 0, 0, operator),
    options.template | (options.typical === true ? 2 : 0),
    ...(options.template === 0 ? atBytes(adaptive) : []),
    ...encoder.finish(),
  ];
}

const degraded = (rows: Rows): Rows =>
  rows.map((row, y) => row.map((value, x) => ((x * 7 + y * 11) % 23 === 0 ? 1 - value : value)));

describe('codificador aritmético', () => {
  test('decodifica la secuencia de prueba del anexo H.2 de la T.88', () => {
    const decoder = new ArithmeticDecoder(Uint8Array.from(Buffer.from(SEQUENCE_CODED, 'hex')));
    const contexts = new Uint8Array(1);
    const output = new Uint8Array(32);
    for (let bit = 0; bit < 256; bit++) {
      const decision = decoder.decode(contexts, 0);
      output[bit >> 3] = (output[bit >> 3] ?? 0) | (decision << (7 - (bit & 7)));
    }

    expect(Buffer.from(output).toString('hex')).toBe(SEQUENCE_PLAIN);
  });

  test('el codificador de los tests reproduce la misma secuencia', () => {
    const encoder = new ArithmeticEncoder();
    const contexts: Contexts = new Map();
    for (const byte of Buffer.from(SEQUENCE_PLAIN, 'hex')) {
      for (let bit = 7; bit >= 0; bit--) encoder.encode(contexts, 0, (byte >> bit) & 1);
    }

    expect(Buffer.from(encoder.finish()).toString('hex')).toBe(SEQUENCE_CODED);
  });
});

type ParsedSegment = { type: number; page: number; bytes: Uint8Array };

function annexSegments(): ParsedSegment[] {
  const stream = fromBase64(ANNEX_H_DATASTREAM);
  const view = new DataView(stream.buffer, stream.byteOffset, stream.byteLength);
  const output: ParsedSegment[] = [];
  let position = 13;
  while (position < stream.length) {
    const references = (stream[position + 5] ?? 0) >> 5;
    const header = 11 + references;
    const length = view.getUint32(position + header - 4);
    const bytes = stream.subarray(position, position + header + length);
    const type = (stream[position + 4] ?? 0) & 63;
    output.push({ type, page: stream[position + header - 5] ?? 0, bytes });
    position += header + length;
  }
  return output;
}

describe('secuencia de ejemplo del anexo H de la T.88', () => {
  const all = annexSegments();
  const join = (page: number) =>
    Buffer.concat(
      all.filter((segment) => segment.page === page && segment.type !== 51).map((s) => s.bytes),
    );
  const decode = (page: number, height: number) => decodeJbig2(join(page), join(0), 64, height);

  const art = (page: number, height: number) => {
    const result = decode(page, height);
    expect(result.problem).toBeUndefined();
    return Array.from({ length: height }, (_, y) =>
      [...result.bitmap.data.subarray(y * 8, y * 8 + 8)]
        .map((byte) => byte.toString(2).padStart(8, '0'))
        .join('')
        .replaceAll('0', '.')
        .replaceAll('1', '#'),
    );
  };

  test.each([
    ['Huffman y MMR', 1],
    ['codificación aritmética', 2],
  ])('la página con %s dibuja la figura H.1', (_name, page) => {
    expect(art(page, 56)).toEqual(ANNEX_H_PAGE);
  });

  test('la tercera página dibuja «capac» con símbolos refinados y agregados', () => {
    expect(art(3, 37)).toEqual(ANNEX_H_TEXT);
  });
});

describe('regiones genéricas', () => {
  const custom = [
    [
      [-5, -1],
      [4, -3],
      [0, -4],
      [-7, 0],
    ],
    [[-2, -3]],
    [[5, -2]],
    [[-6, 0]],
  ] as const;
  const variants = [0, 1, 2, 3].flatMap((template) =>
    [false, true].flatMap((typical) => [
      [`plantilla ${template}, TPGD ${typical}`, { template, typical }],
      [
        `plantilla ${template} con píxeles AT movidos, TPGD ${typical}`,
        { template, typical, adaptive: custom[template] },
      ],
    ]),
  ) as [string, GenericOptions][];

  test.each(variants)('con %s da el mismo dibujo', (_name, options) => {
    expectDrawing(segments(PAGE, { number: 1, type: GENERIC, data: generic(DRAWING, options) }));
  });

  test.each([false, true])('con la plantilla extendida (TPGD %s) da el mismo dibujo', (typical) => {
    const options = { template: 0, extended: true, typical };

    expectDrawing(segments(PAGE, { number: 1, type: GENERIC, data: generic(DRAWING, options) }));
  });

  test('con MMR da el mismo dibujo que la T.6', () => {
    const data = [...regionInfo(DRAWING), 1, ...fromBase64(NOISE_G4)];

    expectDrawing(segments(PAGE, { number: 1, type: GENERIC, data }));
  });

  test.each([
    ['aritmética', generic(DRAWING, { template: 0, typical: true }), []],
    ['MMR', mmrGeneric(DRAWING), [0, 0]],
  ])('de longitud desconocida %s da el mismo dibujo', (_name, data, marker) => {
    const region = [...data, ...marker, ...u32(HEIGHT)];

    expectDrawing(segments(PAGE, { number: 1, type: GENERIC, data: region, length: 0xffffffff }));
  });
});

describe('página', () => {
  test('por franjas y de altura desconocida da el mismo dibujo', () => {
    const top = crop(DRAWING, 0, 0, WIDTH, 32);
    const bottom = crop(DRAWING, 0, 32, WIDTH, 32);

    expectDrawing(
      segments(
        pageSegment(WIDTH, 0xffffffff, 0, 0x8020),
        { number: 1, type: GENERIC, data: generic(top, { template: 1 }) },
        { number: 2, type: END_OF_STRIPE, data: u32(31) },
        { number: 3, type: GENERIC, data: generic(bottom, { template: 1 }, 0, 32) },
        { number: 4, type: END_OF_STRIPE, data: u32(63) },
      ),
    );
  });

  test.each([
    ['OR', OR, (a: number, b: number) => a | b],
    ['AND', AND, (a: number, b: number) => a & b],
    ['XOR', XOR, (a: number, b: number) => a ^ b],
    ['XNOR', XNOR, (a: number, b: number) => 1 - (a ^ b)],
    ['REPLACE', REPLACE, (_a: number, b: number) => b],
  ])('combina las regiones con %s', (_name, operator, combine) => {
    const patch = crop(DRAWING, 3, 5, 70, 40);
    const expected = DRAWING.map((row, y) =>
      row.map((value, x) =>
        x >= 13 && x < 83 && y >= 9 && y < 49 ? combine(value, pixel(patch, x - 13, y - 9)) : value,
      ),
    );

    expectDrawing(
      segments(
        PAGE,
        { number: 1, type: GENERIC, data: generic(DRAWING, { template: 2 }) },
        { number: 2, type: GENERIC, data: generic(patch, { template: 2 }, 13, 9, operator) },
      ),
      undefined,
      expected,
    );
  });

  test('parte del valor por defecto y recorta lo que sobresale', () => {
    const patch = crop(DRAWING, 0, 0, 40, 40);
    const expected = blank(WIDTH, HEIGHT, 1).map((row, y) =>
      row.map((value, x) => (x >= 120 && y >= 40 ? value & pixel(patch, x - 120, y - 40) : value)),
    );

    expectDrawing(
      segments(pageSegment(WIDTH, HEIGHT, 4), {
        number: 1,
        type: GENERIC,
        data: generic(patch, { template: 3 }, 120, 40, AND),
      }),
      undefined,
      expected,
    );
  });
});

describe('refinamiento', () => {
  const rough = degraded(DRAWING);
  const variants: [string, RefinementOptions][] = [
    ['plantilla 0', { template: 0 }],
    ['plantilla 0 con TPGRON', { template: 0, typical: true }],
    [
      'plantilla 0 con píxeles AT movidos',
      {
        template: 0,
        adaptive: [
          [-2, -1],
          [2, 2],
        ],
      },
    ],
    ['plantilla 1', { template: 1 }],
    ['plantilla 1 con TPGRON', { template: 1, typical: true }],
  ];

  test.each(variants)('de la página con %s da el mismo dibujo', (_name, options) => {
    expectDrawing(
      segments(
        PAGE,
        { number: 1, type: GENERIC, data: generic(rough, { template: 0 }) },
        { number: 2, type: REFINEMENT, data: refinement(DRAWING, rough, options) },
      ),
    );
  });

  test.each(variants)('de regiones intermedias con %s da el mismo dibujo', (_name, options) => {
    const middle = degraded(degraded(rough).slice().reverse()).reverse();

    expectDrawing(
      segments(
        PAGE,
        { number: 1, type: INTERMEDIATE_GENERIC, data: generic(rough, { template: 1 }) },
        {
          number: 2,
          type: INTERMEDIATE_REFINEMENT,
          references: [1],
          data: refinement(middle, rough, options, OR),
        },
        {
          number: 3,
          type: REFINEMENT,
          references: [2],
          data: refinement(DRAWING, middle, options, OR),
        },
      ),
    );
  });
});

describe('flujos rotos u hostiles', () => {
  const good: Segment = { number: 2, type: GENERIC, data: generic(DRAWING, { template: 0 }) };

  test('un segmento roto cuesta ese segmento', () => {
    const broken: Segment = { number: 1, type: GENERIC, data: regionInfo(DRAWING) };
    const result = decodeJbig2(segments(PAGE, broken, good), undefined, WIDTH, HEIGHT);

    expect(result.problem).toContain('segmento 1');
    expect([...result.bitmap.data]).toEqual([...packRows(DRAWING, WIDTH)]);
  });

  test('una región con dimensiones enormes no reserva memoria', () => {
    const huge = [...u32(0xffffff), ...u32(0xffffff), ...u32(0), ...u32(0), 0, 0];
    const data = segments(PAGE, { number: 1, type: GENERIC, data: huge });
    const result = decodeJbig2(data, undefined, WIDTH, HEIGHT);

    expect(result.problem).toContain('segmento 1');
  });

  test('de una región truncada dibuja lo que llega', () => {
    const whole = segments(PAGE, good);
    const result = decodeJbig2(whole.subarray(0, whole.length - 40), undefined, WIDTH, HEIGHT);
    const rows = 32 * result.bitmap.stride;

    expect(result.problem).toContain('truncado');
    expect([...result.bitmap.data.subarray(0, rows)]).toEqual([
      ...packRows(DRAWING, WIDTH).subarray(0, rows),
    ]);
  });

  test('una cabecera cortada no cuelga ni lanza', () => {
    const whole = segments(PAGE, good);
    for (let length = 0; length < 60; length++) {
      expect(() => decodeJbig2(whole.subarray(0, length), undefined, WIDTH, HEIGHT)).not.toThrow();
    }
  });

  test('un refinamiento que se refiere a sí mismo se anota', () => {
    const data = segments(PAGE, {
      number: 1,
      type: REFINEMENT,
      references: [1],
      data: refinement(DRAWING, DRAWING, { template: 0 }),
    });

    expect(decodeJbig2(data, undefined, WIDTH, HEIGHT).problem).toContain('segmento 1');
  });
});
