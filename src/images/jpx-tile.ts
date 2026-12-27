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
import { visitPackets } from './jpx-progression.ts';
import {
  createScratch,
  decodeComponent,
  type Samples,
  type Scratch,
} from './jpx-tile-component.ts';
import { inverseColorTransform } from './jpx-transform.ts';

export type Plane = Area & {
  readonly depth: number;
  readonly xStep: number;
  readonly yStep: number;
  readonly data: Uint8Array | Uint16Array;
};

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
  decodeSamples(scratch, tile, style, planes);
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
    decodeGroup(scratch, tile, 0, TRANSFORMED, planes, true);
    first = TRANSFORMED;
  }
  for (let index = first; index < tile.components.length; index++) {
    decodeGroup(scratch, tile, index, 1, planes, false);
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
  tile: Tile,
  start: number,
  count: number,
  planes: readonly Plane[],
  transform: boolean,
): void {
  const components = tile.components.slice(start, start + count);
  const reference = components[0];
  if (reference === undefined) return;
  const { budget } = scratch;
  const size = areaOf(reference);
  const lower = reference.resolutions[reference.resolutions.length - 2];
  const halfSize = lower === undefined ? 0 : areaOf(lower);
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
    if (plane !== undefined) store(budget, reference, buffer, plane);
  }
  releaseMemory(budget, bytes);
}

function areaOf(area: Area): number {
  return (area.x1 - area.x0) * (area.y1 - area.y0);
}

function store(budget: JpxBudget, component: TileComponent, samples: Samples, plane: Plane): void {
  const width = component.x1 - component.x0;
  const height = component.y1 - component.y0;
  const stride = plane.x1 - plane.x0;
  const offset = 2 ** (plane.depth - 1);
  const maximum = 2 ** plane.depth - 1;
  for (let row = 0; row < height; row++) {
    spendWork(budget, width * STORE_WORK);
    const target = (component.y0 - plane.y0 + row) * stride + component.x0 - plane.x0;
    for (let x = 0; x < width; x++) {
      const value = Math.round((samples[row * width + x] ?? 0) + offset);
      plane.data[target + x] = value < 0 ? 0 : Math.min(value, maximum);
    }
  }
}
