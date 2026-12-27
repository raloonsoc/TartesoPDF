import { isRecord } from '../arena/report.ts';

export type Stage = 'page' | 'open' | 'outside';

const MODULE_GROUPS = [
  'cos',
  'filters',
  'fonts',
  'images',
  'content',
  'raster',
  'render',
  'cli',
] as const;

export type Group = (typeof MODULE_GROUPS)[number] | 'postscript' | 'gc' | 'engine';

export type RasterFunction = {
  readonly file: string;
  readonly name: string;
  readonly micros: number;
};

export type ProfileTotals = Readonly<Record<Stage, ReadonlyMap<Group, number>>> & {
  readonly rasterFunctions: readonly RasterFunction[];
};

type ProfileNode = {
  readonly url: string;
  readonly functionName: string;
  readonly children: readonly number[];
};

export type CpuProfile = {
  readonly nodes: ReadonlyMap<number, ProfileNode>;
  readonly samples: readonly number[];
  readonly timeDeltas: readonly number[];
};

export class ColdProfileError extends Error {
  override readonly name = 'ColdProfileError';
}

const SOURCE_PREFIX = 'src/';
const SOURCE_DIRECTORY = `/${SOURCE_PREFIX}`;
const FILE_SCHEME = /^file:\/\//;
const RASTER_PREFIX = 'src/raster/';
const PAGE_FRAME = 'src/render/render-page.ts';
const OPEN_FRAME = 'src/render/open-document.ts';
const POSTSCRIPT_PREFIX = 'src/content/calculator-';
const GC_FRAME = '(garbage collector)';

function isNumberList(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'number');
}

function sourcePath(url: string): string {
  const path = url.replace(FILE_SCHEME, '');
  if (path.startsWith(SOURCE_PREFIX)) return path;
  const start = path.lastIndexOf(SOURCE_DIRECTORY);
  return start < 0 ? url : path.slice(start + 1);
}

function parseNode(value: unknown): readonly [number, ProfileNode] {
  if (isRecord(value) && typeof value['id'] === 'number' && isRecord(value['callFrame'])) {
    const { url, functionName } = value['callFrame'];
    const children = value['children'] ?? [];
    if (typeof url === 'string' && typeof functionName === 'string' && isNumberList(children)) {
      return [value['id'], { url: sourcePath(url), functionName, children }];
    }
  }
  throw new ColdProfileError('el perfil tiene un nodo mal formado');
}

export function parseCpuProfile(text: string): CpuProfile {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new ColdProfileError('el perfil no es JSON válido', { cause: error });
  }
  if (isRecord(value) && Array.isArray(value['nodes'])) {
    const { samples, timeDeltas } = value;
    if (isNumberList(samples) && isNumberList(timeDeltas) && samples.length === timeDeltas.length) {
      return { nodes: new Map(value['nodes'].map(parseNode)), samples, timeDeltas };
    }
  }
  throw new ColdProfileError('el perfil no tiene nodos, muestras y tiempos coherentes');
}

function parentsOf(profile: CpuProfile): ReadonlyMap<number, number> {
  const parents = new Map<number, number>();
  for (const [id, node] of profile.nodes) {
    for (const child of node.children) parents.set(child, id);
  }
  return parents;
}

function stackOf(
  profile: CpuProfile,
  parents: ReadonlyMap<number, number>,
  leaf: number,
): readonly ProfileNode[] {
  const stack: ProfileNode[] = [];
  const visited = new Set<number>();
  let id: number | undefined = leaf;
  while (id !== undefined && !visited.has(id)) {
    visited.add(id);
    const node = profile.nodes.get(id);
    if (node === undefined) throw new ColdProfileError(`el perfil no tiene el nodo ${id}`);
    stack.push(node);
    id = parents.get(id);
  }
  return stack;
}

function stageOf(stack: readonly ProfileNode[]): Stage {
  if (stack.some((node) => node.url === PAGE_FRAME)) return 'page';
  return stack.some((node) => node.url === OPEN_FRAME) ? 'open' : 'outside';
}

function sourceOf(stack: readonly ProfileNode[]): ProfileNode | undefined {
  return stack.find((node) => node.url.startsWith(SOURCE_PREFIX));
}

function groupOf(stack: readonly ProfileNode[], source: ProfileNode | undefined): Group {
  if (stack[0]?.functionName === GC_FRAME) return 'gc';
  if (source === undefined) return 'engine';
  if (source.url.startsWith(POSTSCRIPT_PREFIX)) return 'postscript';
  const moduleName = source.url.split('/')[1];
  return MODULE_GROUPS.find((group) => group === moduleName) ?? 'engine';
}

export function groupProfiles(profiles: readonly CpuProfile[]): ProfileTotals {
  const totals = {
    page: new Map<Group, number>(),
    open: new Map<Group, number>(),
    outside: new Map<Group, number>(),
  };
  const functions = new Map<string, RasterFunction>();
  for (const profile of profiles) {
    const parents = parentsOf(profile);
    for (const [index, leaf] of profile.samples.entries()) {
      const stack = stackOf(profile, parents, leaf);
      const source = sourceOf(stack);
      const stage = stageOf(stack);
      const group = groupOf(stack, source);
      const micros = Math.max(0, profile.timeDeltas[index] ?? 0);
      totals[stage].set(group, (totals[stage].get(group) ?? 0) + micros);
      if (stage !== 'page' || group === 'gc' || !source?.url.startsWith(RASTER_PREFIX)) continue;
      const key = `${source.url} ${source.functionName}`;
      const spent = (functions.get(key)?.micros ?? 0) + micros;
      functions.set(key, { file: source.url, name: source.functionName, micros: spent });
    }
  }
  return { ...totals, rasterFunctions: [...functions.values()] };
}

export function isUsableProfile(profile: CpuProfile): boolean {
  return [...groupProfiles([profile]).page.values()].some((micros) => micros > 0);
}
