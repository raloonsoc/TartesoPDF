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
  if (reference === undefined || !components.some(hasCodedBlocks)) return;
  const { budget } = scratch;
  const size = areaOf(reference);
  const halfSize = Math.max(...components.map(halfSizeOf));
  const bytes = (size * count + halfSize) * SAMPLE_BYTES;
  spendMemory(budget, bytes);
  const create = (length: number): Samples =>
    reference.style.reversible ? new Int32Array(length) : new Float32Array(length);
  const half = create(halfSize);
  const buffers = components.map((component, offset) => {
    const full = create(size);
    const depth = planes[start + offset]?.depth ?? 8;
    decodeComponent(scratch, component, depth, full, half);
    return full;
  });
  if (transform) {
    spendWork(budget, size * count * STORE_WORK);
    inverseColorTransform(buffers);
  }
  for (const [offset, buffer] of buffers.entries()) {
    const plane = planes[start + offset];
    if (plane === undefined) continue;
    store(budget, buffer, plane, planeTile(plane, index, reference, budget));
  }
  releaseMemory(budget, bytes);
}

function areaOf(area: Area): number {
  return (area.x1 - area.x0) * (area.y1 - area.y0);
}

function halfSizeOf({ resolutions }: TileComponent): number {
  const lower = resolutions[resolutions.length - 2];
  return lower === undefined ? 0 : areaOf(lower);
}

function hasCodedBlocks({ resolutions }: TileComponent): boolean {
  return resolutions.some((resolution) =>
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
