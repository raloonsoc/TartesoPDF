import type { ChargeWork } from './charge-work.ts';
import { type JpxColorSpace, readContainer } from './jpx-boxes.ts';
import { createJpxBudget, type JpxBudget, JpxDataError, spendMemory } from './jpx-budget.ts';
import { type CielabEncoding, cielabEncoding } from './jpx-cielab.ts';
import { assembleChannels, type Channel, createRows } from './jpx-channels.ts';
import { type Codestream, readCodestream } from './jpx-codestream.ts';
import { scaleArea } from './jpx-geometry.ts';
import type { Plane } from './jpx-plane.ts';
import { decodeTile } from './jpx-tile.ts';

export type JpxImage = {
  readonly width: number;
  readonly height: number;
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
};

const ROW_BYTES_PER_COLUMN = 16;
const CIELAB_COMPONENTS = 3;

export function decodeJpx(
  data: Uint8Array,
  chargeWork?: ChargeWork,
  options?: JpxOptions,
): JpxImage {
  const budget = options?.budget ?? createJpxBudget(chargeWork);
  const applyPalette = options?.applyPalette ?? true;
  const convertYcc = options?.convertYcc ?? true;
  const container = readContainer(data, budget);
  const codestream = readCodestream(container.codestream, budget);
  const planes = createPlanes(codestream);
  const problem = decodeTiles(codestream, planes, budget);
  const { size } = codestream;
  const channels: readonly Channel[] = assembleChannels(container, planes, applyPalette);
  const frame = { x0: size.x0, y0: size.y0, width: size.x1 - size.x0, height: size.y1 - size.y0 };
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

function createPlanes({ size }: Codestream): Plane[] {
  return size.components.map(({ depth, xStep, yStep }) => {
    const area = scaleArea(size, xStep, yStep);
    return { ...area, depth, xStep, yStep, grid: size, tiles: new Map() };
  });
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
