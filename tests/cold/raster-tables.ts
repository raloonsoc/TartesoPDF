import { basename } from 'node:path';
import { percentText } from '../arena/format-report.ts';
import { formatTable } from '../arena/table.ts';
import type { RasterFunction } from './profile.ts';

const AREAS = {
  'cobertura y barrido': ['coverage', 'edge-list', 'kernel', 'kernel-code'],
  'ordenación de aristas': ['edges'],
  'composición y relleno': [
    'composite',
    'blend',
    'fill',
    'fill-source',
    'soft-mask-row',
    'inked-fill',
    'surface',
    'pixel-code',
    'pixel-module',
    'pixel-words',
    'run-fill',
    'run-mask',
    'solid-span',
    'paper',
  ],
  aplanado: ['flatten', 'path', 'simplify'],
  'formas diminutas': ['tiny', 'speck', 'speck-area', 'thin-stroke'],
  'trazos y guiones': [
    'stroke',
    'dash',
    'dash-pattern',
    'dash-runs',
    'outline',
    'stroke-contour',
    'shape',
  ],
  recorte: [
    'clip',
    'clip-bounds',
    'clip-budget',
    'clip-extents',
    'clip-flood',
    'clip-mask',
    'clip-narrow',
    'clip-rectangle',
    'rectangle-mask',
    'clip-region',
  ],
  imágenes: [
    'draw-image',
    'draw-image-aligned',
    'aligned-lines',
    'image-module',
    'covered-module',
    'footprint-module',
    'image-rows',
    'source-memory',
    'line-memory',
    'draw-image-covered',
    'draw-image-general',
    'image-cell-area',
    'image-draw-pixels',
    'image-draw-types',
    'image-fit',
    'image-grid',
    'oversampled-image',
    'reduce-covered',
    'reduce-plane',
  ],
  transparencia: [
    'transparency',
    'clipped-layer',
    'layer-module',
    'object-backdrop',
    'opaque-object',
  ],
  'mallas y otros': [
    'mesh',
    'mask-values',
    'mesh-canvas',
    'mesh-code',
    'mesh-module',
    'paint-source',
    'raster-error',
  ],
} as const;

export type RasterArea = keyof typeof AREAS;

const TOP_FUNCTIONS = 15;
const DECIMALS = 1;

function isArea(name: string): name is RasterArea {
  return Object.hasOwn(AREAS, name);
}

const AREA_NAMES = Object.keys(AREAS).filter(isArea);

export function rasterArea(file: string): RasterArea | undefined {
  const stem = basename(file, '.ts');
  return AREA_NAMES.find((area) => AREAS[area].some((entry) => entry === stem));
}

export type RasterShare = {
  readonly label: string;
  readonly pageMicros: number;
  readonly pageMilliseconds: number | undefined;
  readonly functions: readonly RasterFunction[];
};

export function rasterAreaTable(documents: readonly RasterShare[]): string {
  const rows = AREA_NAMES.map((area) => [
    area,
    ...documents.map((document) => {
      const micros = document.functions
        .filter((entry) => rasterArea(entry.file) === area)
        .reduce((sum, entry) => sum + entry.micros, 0);
      return percentText(micros, document.pageMicros);
    }),
  ]);
  return formatTable(['Grupo de raster', ...documents.map((document) => document.label)], rows, [
    'left',
    ...documents.map(() => 'right' as const),
  ]);
}

type FunctionCost = {
  readonly name: string;
  readonly file: string;
  total: number;
  topLabel: string;
  top: number;
};

export function rasterFunctionTable(documents: readonly RasterShare[]): string {
  const costs = new Map<string, FunctionCost>();
  let whole = 0;
  for (const document of documents) {
    if (document.pageMilliseconds === undefined || document.pageMicros === 0) continue;
    for (const entry of document.functions) {
      const spent = (entry.micros / document.pageMicros) * document.pageMilliseconds;
      const key = `${entry.file} ${entry.name}`;
      const cost = costs.get(key) ?? {
        name: entry.name,
        file: basename(entry.file),
        total: 0,
        topLabel: document.label,
        top: 0,
      };
      cost.total += spent;
      if (spent > cost.top) {
        cost.top = spent;
        cost.topLabel = document.label;
      }
      costs.set(key, cost);
      whole += spent;
    }
  }
  const rows = [...costs.values()]
    .sort((left, right) => right.total - left.total)
    .slice(0, TOP_FUNCTIONS)
    .map((cost) => [
      cost.name,
      cost.file,
      cost.total.toFixed(DECIMALS),
      percentText(cost.total, whole),
      cost.topLabel,
      cost.top.toFixed(DECIMALS),
    ]);
  return formatTable(
    ['Función', 'Fichero', 'ms (suma)', '% de raster', 'Documento que más aporta', 'sus ms'],
    rows,
    ['left', 'left', 'right', 'right', 'left', 'right'],
  );
}
