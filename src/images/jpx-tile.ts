import {
  releaseMemory,
  type JpxBudget,
  JpxDataError,
  spendMemory,
  spendWork,
} from './jpx-budget.ts';
import { cursorOf, joinBytes } from './jpx-bytes.ts';
import type { Codestream, TileStream } from './jpx-codestream.ts';
import { type Area, buildTile, type Tile, tileArea, type TileComponent } from './jpx-geometry.ts';
import type { PacketStyle, Progression } from './jpx-markers.ts';
import { type PacketReading, readPacket } from './jpx-packets.ts';
import { type Plane, planeTile, type PlaneTile } from './jpx-plane.ts';
import { visitPackets } from './jpx-progression.ts';
import { averageSamples } from './jpx-reduction.ts';
import { type JpxModule, MAX_STORED_SAMPLES, openJpxModule, type Samples } from './jpx-module.ts';
import { createScratch, decodeComponent, type Scratch } from './jpx-tile-component.ts';

const DEFAULT_RESOLUTION_END = 33;
const DEFAULT_COMPONENT_END = 16_384;
const SAMPLE_BYTES = 4;
export const STORE_WORK = 4;
const TRANSFORMED = 3;
const TRUNCATED = 'JPX: faltan paquetes en una baldosa';

type ParsedTile = {
  readonly tile: Tile;
  readonly style: PacketStyle;
  readonly bytes: number;
  readonly problem: string | undefined;
};

export type Reduction = {
  readonly top: number;
  readonly remainingX: number;
  readonly remainingY: number;
};

export type Group = {
  readonly start: number;
  readonly count: number;
  readonly transform: boolean;
};

export function parseTile(
  codestream: Codestream,
  index: number,
  stream: TileStream,
  budget: JpxBudget,
): ParsedTile {
  const { size, main } = codestream;
  const area = tileArea(size, index);
  const style = stream.parameters.packet ?? main.packet;
  if (style === undefined) throw new JpxDataError('JPX: faltan los parámetros de los paquetes');
  const { tile, bytes } = buildTile(size, main, stream.parameters, area, budget);
  const reading = createReading(stream, tile, style, budget);
  let problem: string | undefined;
  try {
    const progressions = progressionsOf(codestream, stream, style);
    const complete = visitPackets(tile, progressions, style.layers, budget, (precinct, layer) =>
      readPacket(reading, precinct, layer),
    );
    if (!complete) problem = TRUNCATED;
  } catch (error) {
    if (!(error instanceof JpxDataError)) throw error;
    problem = error.message;
  }
  return { tile, style, bytes: bytes + reading.bytes, problem };
}

export function decodeTile(
  codestream: Codestream,
  index: number,
  stream: TileStream,
  planes: readonly Plane[],
  budget: JpxBudget,
): string | undefined {
  const { tile, style, bytes, problem } = parseTile(codestream, index, stream, budget);
  const scratch = createScratch(budget);
  if (style.transform && !canTransform(tile) && tile.components.length >= TRANSFORMED) {
    scratch.problem = 'JPX: la transformada de color no encaja con sus componentes';
  }
  for (const group of groupsOf(tile, style)) {
    decodeGroup(scratch, index, tile, group, planes);
  }
  releaseMemory(budget, bytes);
  return problem ?? scratch.problem;
}

export function groupsOf(tile: Tile, style: PacketStyle): Group[] {
  const transformed = style.transform && canTransform(tile);
  const first = transformed ? TRANSFORMED : 0;
  const groups: Group[] = transformed ? [{ start: 0, count: TRANSFORMED, transform: true }] : [];
  for (let start = first; start < tile.components.length; start++) {
    groups.push({ start, count: 1, transform: false });
  }
  return groups;
}

function createReading(
  stream: TileStream,
  tile: Tile,
  style: PacketStyle,
  budget: JpxBudget,
): PacketReading {
  const body = joinCharged(stream.bodies, budget);
  const headers = joinCharged(stream.headers, budget);
  return {
    streams: {
      body: cursorOf(body.data),
      headers: stream.packedHeaders ? cursorOf(headers.data) : undefined,
    },
    style,
    blockStyles: Uint8Array.from(tile.components, (component) => component.style.blockStyle),
    budget,
    bytes: body.bytes + headers.bytes,
  };
}

function joinCharged(
  chunks: readonly Uint8Array[],
  budget: JpxBudget,
): { readonly data: Uint8Array; readonly bytes: number } {
  const bytes = chunks.length > 1 ? chunks.reduce((sum, chunk) => sum + chunk.length, 0) : 0;
  spendMemory(budget, bytes);
  return { data: joinBytes(chunks), bytes };
}

function progressionsOf(
  codestream: Codestream,
  stream: TileStream,
  style: PacketStyle,
): readonly Progression[] {
  if (stream.parameters.progressions.length > 0) return stream.parameters.progressions;
  if (codestream.main.progressions.length > 0) return codestream.main.progressions;
  return [
    {
      resolutionStart: 0,
      componentStart: 0,
      layerEnd: style.layers,
      resolutionEnd: DEFAULT_RESOLUTION_END,
      componentEnd: DEFAULT_COMPONENT_END,
      order: style.order,
    },
  ];
}

function canTransform(tile: Tile): boolean {
  const [first, second, third] = tile.components;
  if (first === undefined || second === undefined || third === undefined) return false;
  return [second, third].every(
    (other) =>
      other.x0 === first.x0 &&
      other.y0 === first.y0 &&
      other.x1 === first.x1 &&
      other.y1 === first.y1 &&
      other.style.reversible === first.style.reversible,
  );
}

export function groupLayout(tile: Tile, { start, count }: Group, planes: readonly Plane[]) {
  const components = tile.components.slice(start, start + count);
  const reductions = components.map((component, offset) =>
    reductionOf(component, planes[start + offset]),
  );
  if (!components.some((component, offset) => hasCodedBlocks(component, reductions[offset]?.top))) {
    return undefined;
  }
  const sizes = components.map((component, offset) =>
    areaOf(component.resolutions[reductions[offset]?.top ?? 0]),
  );
  const halfSize = Math.max(
    ...components.map((component, offset) =>
      areaOf(component.resolutions[(reductions[offset]?.top ?? 0) - 1]),
    ),
  );
  const bytes = (sizes.reduce((sum, size) => sum + size, 0) + halfSize) * SAMPLE_BYTES;
  return { components, reductions, sizes, halfSize, bytes };
}

function decodeGroup(
  scratch: Scratch,
  index: number,
  tile: Tile,
  group: Group,
  planes: readonly Plane[],
): void {
  const layout = groupLayout(tile, group, planes);
  if (layout === undefined) return;
  const { components, reductions, sizes, halfSize, bytes } = layout;
  const { start, count, transform } = group;
  const { budget } = scratch;
  spendMemory(budget, bytes);
  const reversible = components[0]?.style.reversible === true;
  const module = openJpxModule(bytes / SAMPLE_BYTES);
  try {
    const half = module.reserve(halfSize, reversible);
    let area: Area | undefined;
    const buffers = components.map((component, offset) => {
      const { top = 0, remainingX = 0, remainingY = 0 } = reductions[offset] ?? {};
      const full = module.reserve(sizes[offset] ?? 0, reversible);
      const depth = planes[start + offset]?.depth ?? 8;
      decodeComponent(scratch, module, component, depth, full, half, top);
      const resolution = component.resolutions[top] ?? component;
      area = averageSamples(budget, full, resolution, remainingX, remainingY);
      return full.subarray(0, areaOf(area));
    });
    const [first, second, third] = buffers;
    if (transform && first !== undefined && second !== undefined && third !== undefined) {
      spendWork(budget, first.length * count * STORE_WORK);
      module.transformColors(first, second, third);
    }
    for (const [offset, buffer] of buffers.entries()) {
      const plane = planes[start + offset];
      if (plane === undefined || area === undefined) continue;
      store(budget, module, buffer, plane, planeTile(plane, index, area, budget));
    }
  } finally {
    module.release();
  }
  releaseMemory(budget, bytes);
}

function reductionOf(component: TileComponent, plane: Plane | undefined): Reduction {
  const levels = component.resolutions.length - 1;
  const halvingsX = plane?.halvingsX ?? 0;
  const halvingsY = plane?.halvingsY ?? 0;
  const dropped = Math.min(levels, halvingsX, halvingsY);
  return {
    top: levels - dropped,
    remainingX: halvingsX - dropped,
    remainingY: halvingsY - dropped,
  };
}

export function areaOf(area: Area | undefined): number {
  return area === undefined ? 0 : (area.x1 - area.x0) * (area.y1 - area.y0);
}

function hasCodedBlocks({ resolutions }: TileComponent, top: number = 0): boolean {
  return resolutions.some(
    (resolution, index) =>
      index <= top &&
      resolution.precincts.some((precinct) =>
        precinct.bands.some(({ blocks }) => blocks.some((block) => block.passes > 0)),
      ),
  );
}

function store(
  budget: JpxBudget,
  module: JpxModule,
  samples: Samples,
  plane: Plane,
  tile: PlaneTile,
): void {
  for (let start = 0; start < samples.length; start += MAX_STORED_SAMPLES) {
    const length = Math.min(MAX_STORED_SAMPLES, samples.length - start);
    spendWork(budget, length * STORE_WORK);
    module.storeSamples(samples, start, length, plane.depth, tile.data);
  }
}
