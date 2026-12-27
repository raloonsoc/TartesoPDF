import type { ChargeWork } from './charge-work.ts';
import { type JpxColorSpace, readContainer } from './jpx-boxes.ts';
import {
  createJpxBudget,
  type JpxBudget,
  JpxDataError,
  spendMemory,
  spendWork,
} from './jpx-budget.ts';
import { assembleChannels, type Channel, createRows } from './jpx-channels.ts';
import { type Codestream, readCodestream } from './jpx-codestream.ts';
import { scaleArea } from './jpx-geometry.ts';
import { decodeTile, type Plane } from './jpx-tile.ts';

export type JpxImage = {
  readonly width: number;
  readonly height: number;
  readonly colorSpace: JpxColorSpace | undefined;
  readonly colors: readonly number[];
  readonly opacity: { readonly channel: number; readonly premultiplied: boolean } | undefined;
  readonly problem: string | undefined;
  depth(channels: readonly number[]): number;
  rows(channels: readonly number[]): Iterator<Uint8Array | Uint16Array>;
};

export type JpxOptions = {
  readonly ownColors: boolean;
};

const FILL_WORK_SHIFT = 4;

export function decodeJpx(
  data: Uint8Array,
  chargeWork?: ChargeWork,
  options?: JpxOptions,
): JpxImage {
  const budget = createJpxBudget(chargeWork);
  const ownColors = options?.ownColors ?? true;
  const container = readContainer(data);
  const codestream = readCodestream(container.codestream, budget);
  const planes = createPlanes(codestream, budget);
  const problem = decodeTiles(codestream, planes, budget);
  const { size } = codestream;
  const channels: readonly Channel[] = assembleChannels(container, planes, ownColors);
  const frame = { x0: size.x0, y0: size.y0, width: size.x1 - size.x0, height: size.y1 - size.y0 };
  const { colors, opacity, colorSpace } = describeChannels(container, channels);
  return {
    width: frame.width,
    height: frame.height,
    colorSpace,
    colors,
    opacity,
    problem: codestream.problem ?? problem,
    depth: (selected) => Math.max(1, ...selected.map((index) => channels[index]?.depth ?? 1)),
    rows: (selected) =>
      createRows(
        frame,
        channels,
        selected,
        ownColors && colorSpace === 'sycc' ? colors : undefined,
        chargeWork,
      ),
  };
}

function describeChannels(
  container: ReturnType<typeof readContainer>,
  channels: readonly Channel[],
): Pick<JpxImage, 'colors' | 'opacity' | 'colorSpace'> {
  const marked = container.definitions.find(
    (definition) =>
      (definition.type === 1 || definition.type === 2) && definition.channel < channels.length,
  );
  const opacity =
    marked === undefined
      ? undefined
      : { channel: marked.channel, premultiplied: marked.type === 2 };
  const order = new Map<number, number>();
  for (const { channel, type, association } of container.definitions) {
    if (type === 0 && association > 0) order.set(channel, association);
  }
  const colors = channels
    .map((_, index) => index)
    .filter((index) => index !== opacity?.channel)
    .sort((left, right) => (order.get(left) ?? left + 1) - (order.get(right) ?? right + 1));
  return { colors, opacity, colorSpace: container.color };
}

function createPlanes(codestream: Codestream, budget: JpxBudget): Plane[] {
  const { size } = codestream;
  return size.components.map(({ depth, xStep, yStep }) => {
    const area = scaleArea(size, xStep, yStep);
    const samples = (area.x1 - area.x0) * (area.y1 - area.y0);
    spendMemory(budget, samples * (depth > 8 ? 2 : 1));
    spendWork(budget, samples >>> FILL_WORK_SHIFT);
    const data = depth > 8 ? new Uint16Array(samples) : new Uint8Array(samples);
    data.fill(2 ** (depth - 1));
    return { ...area, depth, xStep, yStep, data };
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
