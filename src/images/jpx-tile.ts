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
import {
  createScratch,
  decodeComponent,
  type Samples,
  type Scratch,
} from './jpx-tile-component.ts';
import { inverseColorTransform } from './jpx-transform.ts';

const DEFAULT_RESOLUTION_END = 33;
const DEFAULT_COMPONENT_END = 16_384;
const SAMPLE_BYTES = 4;
const STORE_WORK = 4;
const TRANSFORMED = 3;
const TRUNCATED = 'JPX: faltan paquetes en una baldosa';

export function decodeTile(
  codestream: Codestream,
  index: number,
  stream: TileStream,
  planes: readonly Plane[],
  budget: JpxBudget,
): string | undefined {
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
  const scratch = createScratch(budget);
  decodeSamples(scratch, index, tile, style, planes);
  releaseMemory(budget, bytes + reading.bytes);
  return problem ?? scratch.problem;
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

function decodeSamples(
  scratch: Scratch,
  index: number,
  tile: Tile,
  style: PacketStyle,
  planes: readonly Plane[],
): void {
  const transformed = style.transform && canTransform(tile);
  if (style.transform && !transformed && tile.components.length >= TRANSFORMED) {
    scratch.problem = 'JPX: la transformada de color no encaja con sus componentes';
  }
  let first = 0;
  if (transformed) {
    decodeGroup(scratch, index, tile, 0, TRANSFORMED, planes, true);
    first = TRANSFORMED;
  }
  for (let component = first; component < tile.components.length; component++) {
    decodeGroup(scratch, index, tile, component, 1, planes, false);
  }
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

function decodeGroup(
  scratch: Scratch,
  index: number,
  tile: Tile,
  start: number,
  count: number,
  planes: readonly Plane[],
  transform: boolean,
): void {
  const components = tile.components.slice(start, start + count);
  const reference = components[0];
  if (reference === undefined) return;
  const reductions = components.map((component, offset) =>
    reductionOf(component, planes[start + offset]),
  );
  if (!components.some((component, offset) => hasCodedBlocks(component, reductions[offset]?.top))) {
    return;
  }
  const { budget } = scratch;
  const sizes = components.map((component, offset) =>
    areaOf(component.resolutions[reductions[offset]?.top ?? 0]),
  );
  const halfSize = Math.max(
    ...components.map((component, offset) =>
      areaOf(component.resolutions[(reductions[offset]?.top ?? 0) - 1]),
    ),
  );
  const bytes = (sizes.reduce((sum, size) => sum + size, 0) + halfSize) * SAMPLE_BYTES;
  spendMemory(budget, bytes);
  const create = (length: number): Samples =>
    reference.style.reversible ? new Int32Array(length) : new Float32Array(length);
  const half = create(halfSize);
  let area: Area | undefined;
  const buffers = components.map((component, offset) => {
    const { top = 0, remaining = 0 } = reductions[offset] ?? {};
    const full = create(sizes[offset] ?? 0);
    const depth = planes[start + offset]?.depth ?? 8;
    decodeComponent(scratch, component, depth, full, half, top);
    const resolution = component.resolutions[top] ?? component;
    area = averageSamples(budget, full, resolution, remaining);
    return full.subarray(0, areaOf(area));
  });
  if (transform) {
    spendWork(budget, (buffers[0]?.length ?? 0) * count * STORE_WORK);
    inverseColorTransform(buffers);
  }
  for (const [offset, buffer] of buffers.entries()) {
    const plane = planes[start + offset];
    if (plane === undefined || area === undefined) continue;
    store(budget, buffer, plane, planeTile(plane, index, area, budget));
  }
  releaseMemory(budget, bytes);
}

function reductionOf(
  component: TileComponent,
  plane: Plane | undefined,
): { readonly top: number; readonly remaining: number } {
  const levels = component.resolutions.length - 1;
  const halvings = plane?.halvings ?? 0;
  const dropped = Math.min(levels, halvings);
  return { top: levels - dropped, remaining: halvings - dropped };
}

function areaOf(area: Area | undefined): number {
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

function store(budget: JpxBudget, samples: Samples, plane: Plane, tile: PlaneTile): void {
  const width = tile.x1 - tile.x0;
  const height = tile.y1 - tile.y0;
  const offset = 2 ** (plane.depth - 1);
  const maximum = 2 ** plane.depth - 1;
  for (let row = 0; row < height; row++) {
    spendWork(budget, width * STORE_WORK);
    const start = row * width;
    for (let x = start; x < start + width; x++) {
      const value = Math.round((samples[x] ?? 0) + offset);
      tile.data[x] = value < 0 ? 0 : Math.min(value, maximum);
    }
  }
}
