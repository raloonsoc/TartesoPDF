import { NORMAL_BLEND_CODE, separableModeCode } from './blend.ts';
import { type Clip, isSolidInside, maskRowStart } from './clip-region.ts';
import type { PaintOptions } from './composite.ts';
import type { WorkCharge } from './kernel.ts';
import type { Matrix, Path } from './path.ts';
import { PIXEL_CODE } from './pixel-code.ts';
import { packWord } from './pixel-words.ts';
import { RasterError } from './raster-error.ts';
import type { Color, Surface } from './surface.ts';

const PAGE_BYTES = 65536;
const VERBS_ADDRESS = 128 * 1024;
export const MAX_VERBS = 1024;
export const MAX_COORDINATES = MAX_VERBS * 6;
const POINTS_ADDRESS = VERBS_ADDRESS + MAX_VERBS;
const CELLS_ADDRESS = POINTS_ADDRESS + MAX_COORDINATES * Float64Array.BYTES_PER_ELEMENT;
const MASK_ADDRESS = 448 * 1024;
export const MAX_MASK_CELLS = 1 << 16;
export const SURFACE_ADDRESS = 704 * 1024;
const CHANNELS = 4;
const MIN_COPIED_CELLS = 32;

type Operation = (...values: number[]) => number;

export type PixelOperations = {
  readonly fill: Operation;
  readonly proveSimple: Operation;
  readonly paper: Operation;
  readonly resample: Operation;
  readonly unpack: Operation;
  readonly direct: Operation;
  readonly accumulate: Operation;
  readonly blend: Operation;
  readonly paintTiny: Operation;
  readonly measureSpeck: Operation;
  readonly paintSpeck: Operation;
  readonly tint: Operation;
  readonly paintRuns: Operation;
  readonly measureMask: Operation;
  readonly blendColors: Operation;
  readonly blendBytes: Operation;
  readonly mergeBytes: Operation;
  readonly mixBytes: Operation;
  readonly average: Operation;
  readonly cover: Operation;
};

export type PixelMemory = {
  readonly memory: WebAssembly.Memory;
  readonly verbs: Uint8Array;
  readonly points: Float64Array;
  readonly cells: Float32Array;
  readonly mask: Float32Array;
  clip: Clip | undefined;
  operations: PixelOperations | undefined;
};

type Proof = { readonly simple: boolean; readonly maxScale: number };

const PROOF_DETAIL = 8;
const proofs = new WeakMap<Path, Proof>();
const memories = new WeakMap<Uint8ClampedArray, PixelMemory>();
let compiled: WebAssembly.Module | undefined;

export function createModulePixels(width: number, height: number): Uint8ClampedArray {
  const length = width * height * CHANNELS;
  const target = createPixelMemory(length);
  const pixels = new Uint8ClampedArray(target.memory.buffer, SURFACE_ADDRESS, length);
  memories.set(pixels, target);
  return pixels;
}

export function createPixelMemory(length: number): PixelMemory {
  const pages = Math.ceil((SURFACE_ADDRESS + length) / PAGE_BYTES);
  let memory: WebAssembly.Memory;
  try {
    memory = new WebAssembly.Memory({ initial: pages, maximum: pages });
  } catch (error) {
    throw new RasterError('No se pudo reservar la superficie de la página', { cause: error });
  }
  return {
    memory,
    verbs: new Uint8Array(memory.buffer, VERBS_ADDRESS, MAX_VERBS),
    points: new Float64Array(memory.buffer, POINTS_ADDRESS, MAX_COORDINATES),
    cells: new Float32Array(memory.buffer, CELLS_ADDRESS, MAX_MASK_CELLS),
    mask: new Float32Array(memory.buffer, MASK_ADDRESS, MAX_MASK_CELLS),
    clip: undefined,
    operations: undefined,
  };
}

export function pixelMemory(surface: Surface): PixelMemory | undefined {
  return memories.get(surface.pixels);
}

export function pixelOperations(target: PixelMemory): PixelOperations {
  target.operations ??= instantiate(target);
  return target.operations;
}

export function fillInModule(
  surface: Surface,
  path: Path,
  matrix: Matrix,
  color: Color,
  clip: Clip | undefined,
  paint: PaintOptions | undefined,
  charge: WorkCharge | undefined,
  proven = false,
): boolean {
  const { verbs, points } = path;
  if (verbs.length > MAX_VERBS || points.length > MAX_COORDINATES) return false;
  if (!blendsPlainly(paint)) return false;
  const target = pixelMemory(surface);
  if (target === undefined) return false;
  const operations = pixelOperations(target);
  target.verbs.set(verbs);
  if (!proven && !provesSimple(target, path, matrix)) return false;
  target.points.set(points);
  const { stripes } = surface;
  target.clip = clip;
  const work = operations.fill(
    verbs.length,
    points.length,
    matrix.a,
    matrix.b,
    matrix.c,
    matrix.d,
    matrix.e,
    matrix.f,
    packWord(color.red, color.green, color.blue, 0),
    paint?.opacity ?? 1,
    surface.width,
    surface.height,
    clip?.left ?? 0,
    clip?.top ?? 0,
    clip?.right ?? surface.width,
    clip?.bottom ?? surface.height,
    stripes?.index ?? 0,
    stripes?.count ?? 1,
    stripes?.offset ?? 0,
    clip?.mask === undefined ? 0 : 1,
  );
  target.clip = undefined;
  if (work < 0) return false;
  charge?.(work);
  return true;
}

export function isSimpleOutline(surface: Surface, outline: Path, matrix: Matrix): boolean {
  const { a, b, c, d } = matrix;
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  const known = proofs.get(outline);
  if (known !== undefined && scale <= known.maxScale) return known.simple;
  const target = pixelMemory(surface);
  const { verbs, points } = outline;
  if (target === undefined || verbs.length > MAX_VERBS || points.length > MAX_COORDINATES) {
    return false;
  }
  target.verbs.set(verbs);
  const detailed = {
    a: a * PROOF_DETAIL,
    b: b * PROOF_DETAIL,
    c: c * PROOF_DETAIL,
    d: d * PROOF_DETAIL,
    e: 0,
    f: 0,
  };
  const simple = provesSimple(target, outline, detailed);
  proofs.set(outline, { simple, maxScale: scale * PROOF_DETAIL });
  return simple;
}

function provesSimple(
  target: PixelMemory,
  { verbs, points }: Path,
  { a, b, c, d, e, f }: Matrix,
): boolean {
  const { proveSimple } = pixelOperations(target);
  target.points.set(points);
  return proveSimple(verbs.length, points.length, a, b, c, d, e, f) === 1;
}

export function blendsPlainly(paint: PaintOptions | undefined): boolean {
  return paint?.softMask === undefined && rowBlendCode(paint) === NORMAL_BLEND_CODE;
}

export function rowBlendCode(paint: PaintOptions | undefined): number | undefined {
  if (paint === undefined) return NORMAL_BLEND_CODE;
  return paintsOnly(paint) ? separableModeCode(paint.blendMode) : undefined;
}

function paintsOnly(paint: PaintOptions): boolean {
  return (
    paint.opacity > 0 &&
    paint.opacity <= 1 &&
    paint.knockout === undefined &&
    paint.object === undefined &&
    paint.shape === undefined &&
    paint.coverageMask === undefined
  );
}

function copyMask(
  target: PixelMemory,
  left: number,
  top: number,
  right: number,
  bottom: number,
): boolean {
  const { clip, mask } = target;
  const source = clip?.mask;
  if (clip === undefined || source === undefined) return false;
  if (isSolidInside(clip, left, top, right, bottom)) return false;
  let index = 0;
  for (let row = top; row < bottom; row++) {
    const start = maskRowStart(clip, row);
    if (right - left >= MIN_COPIED_CELLS) {
      mask.set(source.subarray(start + left, start + right), index);
      index += right - left;
      continue;
    }
    for (let column = left; column < right; column++) mask[index++] = source[start + column] ?? 0;
  }
  return true;
}

function instantiate(target: PixelMemory): PixelOperations {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(PIXEL_CODE));
  const { exports } = new WebAssembly.Instance(compiled, {
    env: {
      memory: target.memory,
      mask: (left: number, top: number, right: number, bottom: number) =>
        copyMask(target, left, top, right, bottom) ? 1 : 0,
    },
  });
  return {
    fill: operation(exports, 'fill'),
    proveSimple: operation(exports, 'prove_simple'),
    paper: operation(exports, 'paper'),
    resample: operation(exports, 'resample'),
    unpack: operation(exports, 'unpack'),
    direct: operation(exports, 'direct'),
    accumulate: operation(exports, 'accumulate'),
    blend: operation(exports, 'blend'),
    paintTiny: operation(exports, 'paint_tiny'),
    measureSpeck: operation(exports, 'measure_speck'),
    paintSpeck: operation(exports, 'paint_speck'),
    tint: operation(exports, 'tint'),
    paintRuns: operation(exports, 'paint_runs'),
    measureMask: operation(exports, 'measure_mask'),
    blendColors: operation(exports, 'blend_colors'),
    blendBytes: operation(exports, 'blend_bytes'),
    mergeBytes: operation(exports, 'merge_bytes'),
    mixBytes: operation(exports, 'mix_bytes'),
    average: operation(exports, 'average'),
    cover: operation(exports, 'cover'),
  };
}

function operation(exports: Readonly<Record<string, unknown>>, name: string): Operation {
  const exported = exports[name];
  if (typeof exported !== 'function') {
    throw new RasterError('El módulo de píxeles no exporta lo que se esperaba');
  }
  return exported as Operation;
}
