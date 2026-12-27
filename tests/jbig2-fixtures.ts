import { ArithmeticEncoder, type Contexts } from './jbig2-coders.ts';

export type Rows = number[][];

export const blank = (width: number, height: number, value = 0): Rows =>
  Array.from({ length: height }, () => new Array<number>(width).fill(value));

export const pixel = (rows: Rows, x: number, y: number): number => rows[y]?.[x] ?? 0;

export function crop(rows: Rows, left: number, top: number, width: number, height: number): Rows {
  return Array.from({ length: height }, (_, y) =>
    Array.from({ length: width }, (_unused, x) => pixel(rows, left + x, top + y)),
  );
}

type Offset = readonly [number, number];

type TemplatePixel = { readonly at: number } | { readonly fixed: Offset };

const at = (index: number): TemplatePixel => ({ at: index });

function span(from: number, to: number, y: number): TemplatePixel[] {
  return Array.from({ length: to - from + 1 }, (_, index) => ({ fixed: [from + index, y] }));
}

const GENERIC_TEMPLATES: readonly (readonly TemplatePixel[])[] = [
  [at(3), ...span(-1, 1, -2), at(2), at(1), ...span(-2, 2, -1), at(0), ...span(-4, -1, 0)],
  [...span(-1, 2, -2), ...span(-2, 2, -1), at(0), ...span(-3, -1, 0)],
  [...span(-1, 1, -2), ...span(-2, 1, -1), at(0), ...span(-2, -1, 0)],
  [...span(-3, 1, -1), at(0), ...span(-4, -1, 0)],
];

const EXTENDED_TEMPLATE: readonly TemplatePixel[] = [
  at(10),
  at(3),
  at(1),
  at(4),
  at(8),
  at(11),
  at(2),
  ...span(-1, 1, -1),
  at(5),
  at(9),
  at(7),
  at(6),
  at(0),
  ...span(-1, -1, 0),
];

export const NOMINAL_AT: readonly (readonly Offset[])[] = [
  [
    [3, -1],
    [-3, -1],
    [2, -2],
    [-2, -2],
  ],
  [[3, -1]],
  [[2, -1]],
  [[2, -1]],
];

export const NOMINAL_EXTENDED_AT: readonly Offset[] = [
  [-2, 0],
  [0, -2],
  [-2, -1],
  [-1, -2],
  [1, -2],
  [2, -1],
  [-3, 0],
  [-4, 0],
  [2, -2],
  [3, -1],
  [-2, -2],
  [-3, -1],
];

const TYPICAL_CONTEXTS = ['1001101100100101', '0011110010101', '0011100101', '0110010101'].map(
  (text) => Number.parseInt(text, 2),
);

export type GenericOptions = {
  readonly template: number;
  readonly typical?: boolean;
  readonly extended?: boolean;
  readonly adaptive?: readonly Offset[];
  readonly skip?: Rows;
};

export function atBytes(offsets: readonly Offset[]): number[] {
  return offsets.flatMap(([x, y]) => [x & 0xff, y & 0xff]);
}

export function adaptivePixels(options: GenericOptions): readonly Offset[] {
  if (options.adaptive !== undefined) return options.adaptive;
  if (options.extended === true) return NOMINAL_EXTENDED_AT;
  return NOMINAL_AT[options.template] ?? [];
}

export function encodeGeneric(
  encoder: ArithmeticEncoder,
  contexts: Contexts,
  rows: Rows,
  options: GenericOptions,
): void {
  const template =
    options.extended === true ? EXTENDED_TEMPLATE : (GENERIC_TEMPLATES[options.template] ?? []);
  const adaptive = adaptivePixels(options);
  const offsets = template.map(
    (item): Offset => ('at' in item ? (adaptive[item.at] ?? [0, 0]) : item.fixed),
  );
  let typical = 0;
  for (const [y, row] of rows.entries()) {
    if (options.typical === true) {
      const same = row.every((value, x) => value === pixel(rows, x, y - 1)) ? 1 : 0;
      encoder.encode(contexts, TYPICAL_CONTEXTS[options.template] ?? 0, same ^ typical);
      typical = same;
      if (same === 1) continue;
    }
    for (const [x, value] of row.entries()) {
      if (options.skip !== undefined && pixel(options.skip, x, y) === 1) continue;
      let context = 0;
      for (const [dx, dy] of offsets) context = context * 2 + pixel(rows, x + dx, y + dy);
      encoder.encode(contexts, context, value);
    }
  }
}

export function genericData(rows: Rows, options: GenericOptions): Uint8Array {
  const encoder = new ArithmeticEncoder();
  encodeGeneric(encoder, new Map(), rows, options);
  return encoder.finish();
}

const REFINEMENT_CODED: readonly (readonly Offset[])[] = [
  [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
  ],
  [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
  ],
];

const REFINEMENT_REFERENCE: readonly (readonly Offset[])[] = [
  [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1],
  ],
  [
    [0, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ],
];

export type RefinementOptions = {
  readonly template: number;
  readonly typical?: boolean;
  readonly adaptive?: readonly [Offset, Offset];
  readonly dx?: number;
  readonly dy?: number;
};

export function encodeRefinement(
  encoder: ArithmeticEncoder,
  contexts: Contexts,
  rows: Rows,
  reference: Rows,
  options: RefinementOptions,
): void {
  const { template, dx = 0, dy = 0 } = options;
  const coded = [...(REFINEMENT_CODED[template] ?? [])];
  const referenced = [...(REFINEMENT_REFERENCE[template] ?? [])];
  if (template === 0 && options.adaptive !== undefined) {
    coded[0] = options.adaptive[0];
    referenced[0] = options.adaptive[1];
  }
  const typicalContext = template === 0 ? 0b10000 : 0b1000;
  let typical = 0;
  for (const [y, row] of rows.entries()) {
    const prediction = (x: number): number | undefined => {
      const center = pixel(reference, x - dx, y - dy);
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          if (pixel(reference, x - dx + i, y - dy + j) !== center) return undefined;
        }
      }
      return center;
    };
    if (options.typical === true) {
      const same = row.every((value, x) => (prediction(x) ?? value) === value) ? 1 : 0;
      encoder.encode(contexts, typicalContext, same ^ typical);
      typical = same;
    }
    for (const [x, value] of row.entries()) {
      if (typical === 1 && prediction(x) !== undefined) continue;
      let context = 0;
      for (const [i, j] of coded) context = context * 2 + pixel(rows, x + i, y + j);
      for (const [i, j] of referenced) {
        context = context * 2 + pixel(reference, x - dx + i, y - dy + j);
      }
      encoder.encode(contexts, context, value);
    }
  }
}
