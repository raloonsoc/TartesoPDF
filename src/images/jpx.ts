import type { ChargeWork } from './charge-work.ts';
import type { ImageExtent } from './image-extent.ts';
import { MAX_JPX_REDUCED_BYTES } from './image-limits.ts';
import { type JpxColorSpace, readContainer } from './jpx-boxes.ts';
import {
  createJpxBudget,
  type JpxBudget,
  JpxDataError,
  JpxMemoryError,
  JpxWorkError,
  spendMemory,
} from './jpx-budget.ts';
import { assembleChannels, type Channel, createRows } from './jpx-channels.ts';
import { type CielabEncoding, cielabEncoding } from './jpx-cielab.ts';
import { type Codestream, readCodestream } from './jpx-codestream.ts';
import { estimateHalvings } from './jpx-estimate.ts';
import type { Plane } from './jpx-plane.ts';
import { createPlanes, maxHalvings, reducedFrame } from './jpx-reduction.ts';
import { decodeTile } from './jpx-tile.ts';

export type JpxImage = {
  readonly width: number;
  readonly height: number;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly extent: ImageExtent | undefined;
  readonly colorSpace: JpxColorSpace | undefined;
  readonly cielab: CielabEncoding | undefined;
  readonly colors: readonly number[];
  readonly declaredColors: boolean;
  readonly opacity: { readonly channel: number; readonly premultiplied: boolean } | undefined;
  readonly problem: string | undefined;
  depth(channels: readonly number[]): number;
  rows(channels: readonly number[]): Iterator<Uint8Array | Uint16Array>;
};

export type JpxOptions = {
  readonly applyPalette?: boolean;
  readonly convertYcc?: boolean;
  readonly budget?: JpxBudget;
  readonly reducible?: boolean;
};

const ROW_BYTES_PER_COLUMN = 16;
const MAX_ATTEMPTS_WORK = 2;
const CIELAB_COMPONENTS = 3;

export function decodeJpx(
  data: Uint8Array,
  chargeWork?: ChargeWork,
  options?: JpxOptions,
): JpxImage {
  const budget = options?.budget ?? createJpxBudget(chargeWork);
  const container = readContainer(data, budget);
  const codestream = readCodestream(container.codestream, budget);
  const reducible = options?.reducible === true && container.palette === undefined;
  const limit = reducible ? maxHalvings(codestream) : 0;
  const { retained, work } = budget;
  let allowance = work * MAX_ATTEMPTS_WORK;
  const available = (halvings: number) =>
    halvings > 0 && halvings < limit ? Math.min(retained, MAX_JPX_REDUCED_BYTES) : retained;
  for (let halvings = estimateHalvings(codestream, limit, budget, available); ; halvings++) {
    const reserved = retained - available(halvings);
    const granted = Math.min(work, allowance);
    budget.work = granted;
    budget.retained = retained - reserved;
    try {
      const image = decodeReduced(container, codestream, halvings, budget, chargeWork, options);
      budget.retained += reserved;
      return image;
    } catch (error) {
      const exhausted = error instanceof JpxMemoryError || error instanceof JpxWorkError;
      allowance -= granted - Math.max(0, budget.work);
      if (!exhausted || halvings >= limit || allowance <= 0) throw error;
    }
  }
}

function decodeReduced(
  container: ReturnType<typeof readContainer>,
  codestream: Codestream,
  halvings: number,
  budget: JpxBudget,
  chargeWork: ChargeWork | undefined,
  options: JpxOptions | undefined,
): JpxImage {
  const applyPalette = options?.applyPalette ?? true;
  const convertYcc = options?.convertYcc ?? true;
  const planes = createPlanes(codestream, halvings);
  const problem = decodeTiles(codestream, planes, budget);
  const { size } = codestream;
  const channels: readonly Channel[] = assembleChannels(container, planes, applyPalette);
  const { frame, extent } = reducedFrame(size, halvings);
  spendMemory(budget, channels.length * frame.width * ROW_BYTES_PER_COLUMN);
  const { colors, declaredColors, opacity, colorSpace } = describeChannels(container, channels);
  const cielab =
    colorSpace === 'cielab' && colors.length >= CIELAB_COMPONENTS
      ? cielabEncoding(
          container.cielab,
          colors.slice(0, CIELAB_COMPONENTS).map((index) => channels[index]?.depth ?? 1),
        )
      : undefined;
  return {
    width: frame.width,
    height: frame.height,
    sourceWidth: size.x1 - size.x0,
    sourceHeight: size.y1 - size.y0,
    extent,
    colorSpace,
    cielab,
    colors,
    declaredColors,
    opacity,
    problem: codestream.problem ?? problem,
    depth: (selected) => Math.max(1, ...selected.map((index) => channels[index]?.depth ?? 1)),
    rows: (selected) =>
      createRows(
        frame,
        channels,
        selected,
        convertYcc && colorSpace === 'sycc' ? colors : undefined,
        chargeWork,
      ),
  };
}

function describeChannels(
  container: ReturnType<typeof readContainer>,
  channels: readonly Channel[],
): Pick<JpxImage, 'colors' | 'declaredColors' | 'opacity' | 'colorSpace'> {
  const marked = container.definitions.find(
    (definition) =>
      (definition.type === 1 || definition.type === 2) && definition.channel < channels.length,
  );
  const opacity =
    marked === undefined
      ? undefined
      : { channel: marked.channel, premultiplied: marked.type === 2 };
  const order = new Map<number, number>();
  const defined = new Set<number>();
  const others = new Set<number>();
  for (const { channel, type, association } of container.definitions) {
    if (type !== 0) {
      others.add(channel);
      continue;
    }
    defined.add(channel);
    if (association > 0) order.set(channel, association);
  }
  const declaredColors = defined.size > 0;
  const colors = channels
    .map((_, index) => index)
    .filter((index) => (declaredColors ? defined.has(index) : !others.has(index)))
    .sort((left, right) => (order.get(left) ?? left + 1) - (order.get(right) ?? right + 1));
  return { colors, declaredColors, opacity, colorSpace: container.color };
}

function decodeTiles(
  codestream: Codestream,
  planes: readonly Plane[],
  budget: JpxBudget,
): string | undefined {
  const { size, tiles } = codestream;
  const count = size.tilesWide * size.tilesHigh;
  let problem = tiles.size < count ? 'JPX: faltan baldosas en el codestream' : undefined;
  for (const [index, stream] of tiles) {
    try {
      problem = decodeTile(codestream, index, stream, planes, budget) ?? problem;
    } catch (error) {
      if (!(error instanceof JpxDataError)) throw error;
      problem = error.message;
    }
  }
  return problem;
}
