import { type JpxBudget, JpxDataError, spendMemory, spendWork } from './jpx-budget.ts';
import type { CodingParameters, CodingStyle, ImageSize, Quantization } from './jpx-markers.ts';
import { createTagTree, tagTreeNodes, type TagTree } from './jpx-tag-tree.ts';

export const HIGH_HORIZONTAL = 1;
export const HIGH_VERTICAL = 2;
const DEFAULT_PRECINCT_EXPONENT = 15;

export type Area = {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
};

export type Segment = {
  passes: number;
  readonly capacity: number;
  readonly chunks: Uint8Array[];
};

export type CodeBlock = Area & {
  passes: number;
  zeroPlanes: number;
  lengthBits: number;
  segments: Segment[] | undefined;
};

export type Band = Area & {
  readonly orientation: number;
  readonly exponent: number;
  readonly mantissa: number;
};

export type PrecinctBand = {
  readonly band: Band;
  readonly blocksWide: number;
  readonly blocks: CodeBlock[];
  readonly inclusion: TagTree;
  readonly zeros: TagTree;
};

export type Precinct = {
  readonly component: number;
  readonly resolution: number;
  readonly index: number;
  readonly x: number;
  readonly y: number;
  nextLayer: number;
  readonly bands: PrecinctBand[];
};

export type Resolution = Area & {
  readonly bands: readonly Band[];
  readonly precincts: Precinct[];
};

export type TileComponent = Area & {
  readonly style: CodingStyle;
  readonly quantization: Quantization;
  readonly shift: number;
  readonly resolutions: readonly Resolution[];
};

export type Tile = Area & {
  readonly components: readonly TileComponent[];
  readonly precincts: readonly Precinct[];
};

type Building = {
  readonly budget: JpxBudget;
  bytes: number;
};

type Placement = {
  readonly component: number;
  readonly resolution: number;
  readonly levelScale: number;
  readonly xStep: number;
  readonly yStep: number;
  readonly tile: Area;
};

const RESOLUTION_BYTES = 640;
const PRECINCT_BYTES = 320;
const PRECINCT_BAND_BYTES = 1024;
const BLOCK_BYTES = 192;
const TREE_NODE_BYTES = 5;
const RESOLUTION_WORK = 1024;
const PRECINCT_WORK = 64;
const BLOCK_WORK = 16;

export function tileArea(size: ImageSize, index: number): Area {
  const column = index % size.tilesWide;
  const row = Math.floor(index / size.tilesWide);
  return {
    x0: Math.max(size.tileX + column * size.tileWidth, size.x0),
    y0: Math.max(size.tileY + row * size.tileHeight, size.y0),
    x1: Math.min(size.tileX + (column + 1) * size.tileWidth, size.x1),
    y1: Math.min(size.tileY + (row + 1) * size.tileHeight, size.y1),
  };
}

export function scaleArea(area: Area, xStep: number, yStep: number): Area {
  return {
    x0: Math.ceil(area.x0 / xStep),
    y0: Math.ceil(area.y0 / yStep),
    x1: Math.ceil(area.x1 / xStep),
    y1: Math.ceil(area.y1 / yStep),
  };
}

export function buildTile(
  size: ImageSize,
  main: CodingParameters,
  own: CodingParameters,
  area: Area,
  budget: JpxBudget,
): { readonly tile: Tile; readonly bytes: number } {
  const building: Building = { budget, bytes: 0 };
  const precincts: Precinct[] = [];
  const components = size.components.map((component, index) => {
    const style = own.styles.get(index) ?? own.style ?? main.styles.get(index) ?? main.style;
    const quantization =
      own.quantizations.get(index) ??
      own.quantization ??
      main.quantizations.get(index) ??
      main.quantization;
    if (style === undefined || quantization === undefined) {
      throw new JpxDataError('JPX: faltan los parámetros de codificación');
    }
    const shift = own.shifts.get(index) ?? main.shifts.get(index) ?? 0;
    const bounds = scaleArea(area, component.xStep, component.yStep);
    const resolutions = Array.from({ length: style.levels + 1 }, (_, resolution) => {
      const placement: Placement = {
        component: index,
        resolution,
        levelScale: 2 ** (style.levels - resolution),
        xStep: component.xStep,
        yStep: component.yStep,
        tile: area,
      };
      return buildResolution(building, bounds, style, quantization, placement);
    });
    for (const resolution of resolutions) {
      for (const precinct of resolution.precincts) precincts.push(precinct);
    }
    const { x0, y0, x1, y1 } = bounds;
    return { x0, y0, x1, y1, style, quantization, shift, resolutions };
  });
  const { x0, y0, x1, y1 } = area;
  return { tile: { x0, y0, x1, y1, components, precincts }, bytes: building.bytes };
}

function reserve(building: Building, bytes: number): void {
  spendMemory(building.budget, bytes);
  building.bytes += bytes;
}

function buildResolution(
  building: Building,
  component: Area,
  style: CodingStyle,
  quantization: Quantization,
  placement: Placement,
): Resolution {
  spendWork(building.budget, RESOLUTION_WORK);
  reserve(building, RESOLUTION_BYTES);
  const { resolution, levelScale } = placement;
  const area = scaleArea(component, levelScale, levelScale);
  const { x0, y0, x1, y1 } = area;
  const bands = buildBands(component, style, quantization, resolution);
  const size = style.precincts?.[resolution];
  const exponentX = size === undefined ? DEFAULT_PRECINCT_EXPONENT : size & 0x0f;
  const exponentY = size === undefined ? DEFAULT_PRECINCT_EXPONENT : size >> 4;
  const precincts: Precinct[] = [];
  if (area.x1 <= area.x0 || area.y1 <= area.y0) return { x0, y0, x1, y1, bands, precincts };
  const firstX = Math.floor(area.x0 / 2 ** exponentX);
  const firstY = Math.floor(area.y0 / 2 ** exponentY);
  const wide = Math.ceil(area.x1 / 2 ** exponentX) - firstX;
  const high = Math.ceil(area.y1 / 2 ** exponentY) - firstY;
  spendWork(building.budget, wide * high * PRECINCT_WORK);
  const half = resolution === 0 ? 0 : 1;
  const widthExponent = exponentX - half;
  const heightExponent = exponentY - half;
  for (let row = 0; row < high; row++) {
    for (let column = 0; column < wide; column++) {
      reserve(building, PRECINCT_BYTES);
      const x = (firstX + column) * 2 ** exponentX * levelScale * placement.xStep;
      const y = (firstY + row) * 2 ** exponentY * levelScale * placement.yStep;
      const precinctBands: PrecinctBand[] = [];
      for (const band of bands) {
        const cell = {
          x0: Math.max(band.x0, (firstX + column) * 2 ** widthExponent),
          y0: Math.max(band.y0, (firstY + row) * 2 ** heightExponent),
          x1: Math.min(band.x1, (firstX + column + 1) * 2 ** widthExponent),
          y1: Math.min(band.y1, (firstY + row + 1) * 2 ** heightExponent),
        };
        if (cell.x1 <= cell.x0 || cell.y1 <= cell.y0) continue;
        precinctBands.push(
          buildPrecinctBand(
            building,
            band,
            cell,
            Math.min(style.blockWidth, widthExponent),
            Math.min(style.blockHeight, heightExponent),
          ),
        );
      }
      precincts.push({
        component: placement.component,
        resolution,
        index: row * wide + column,
        x: Math.max(placement.tile.x0, x),
        y: Math.max(placement.tile.y0, y),
        nextLayer: 0,
        bands: precinctBands,
      });
    }
  }
  return { x0, y0, x1, y1, bands, precincts };
}

function buildBands(
  component: Area,
  style: CodingStyle,
  quantization: Quantization,
  resolution: number,
): Band[] {
  const level = resolution === 0 ? style.levels : style.levels - resolution + 1;
  const orientations = resolution === 0 ? [0] : [1, 2, 3];
  return orientations.map((orientation) => {
    const offsetX = (orientation & HIGH_HORIZONTAL) !== 0 ? 2 ** (level - 1) : 0;
    const offsetY = (orientation & HIGH_VERTICAL) !== 0 ? 2 ** (level - 1) : 0;
    const scale = 2 ** level;
    const position = resolution === 0 ? 0 : 3 * (resolution - 1) + orientation;
    const index = quantization.derived ? 0 : position;
    const stored = quantization.exponents[index];
    if (stored === undefined) throw new JpxDataError('JPX: falta la cuantización de una subbanda');
    const exponent = quantization.derived ? stored - style.levels + level : stored;
    return {
      orientation,
      exponent,
      mantissa: quantization.mantissas[index] ?? 0,
      x0: Math.ceil((component.x0 - offsetX) / scale),
      y0: Math.ceil((component.y0 - offsetY) / scale),
      x1: Math.ceil((component.x1 - offsetX) / scale),
      y1: Math.ceil((component.y1 - offsetY) / scale),
    };
  });
}

function buildPrecinctBand(
  building: Building,
  band: Band,
  cell: Area,
  widthExponent: number,
  heightExponent: number,
): PrecinctBand {
  const width = 2 ** widthExponent;
  const height = 2 ** heightExponent;
  const firstX = Math.floor(cell.x0 / width);
  const firstY = Math.floor(cell.y0 / height);
  const wide = Math.ceil(cell.x1 / width) - firstX;
  const high = Math.ceil(cell.y1 / height) - firstY;
  const nodes = tagTreeNodes(wide, high);
  reserve(building, PRECINCT_BAND_BYTES + wide * high * BLOCK_BYTES + 2 * nodes * TREE_NODE_BYTES);
  spendWork(building.budget, wide * high * BLOCK_WORK);
  const blocks: CodeBlock[] = [];
  for (let row = 0; row < high; row++) {
    for (let column = 0; column < wide; column++) {
      blocks.push({
        x0: Math.max(cell.x0, (firstX + column) * width),
        y0: Math.max(cell.y0, (firstY + row) * height),
        x1: Math.min(cell.x1, (firstX + column + 1) * width),
        y1: Math.min(cell.y1, (firstY + row + 1) * height),
        passes: 0,
        zeroPlanes: 0,
        lengthBits: 3,
        segments: undefined,
      });
    }
  }
  return {
    band,
    blocksWide: wide,
    blocks,
    inclusion: createTagTree(wide, high),
    zeros: createTagTree(wide, high),
  };
}
