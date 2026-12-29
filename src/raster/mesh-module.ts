import type { WorkCharge } from './coverage.ts';
import type { PixelWindow } from './mesh.ts';
import { MESH_CODE } from './mesh-code.ts';
import { RasterError } from './raster-error.ts';
import type { Stripes } from './surface.ts';

const PAGE_BYTES = 65_536;
const PATCH_CORNERS = 4;
const PATCH_VERTEX_VALUES = 4;
const COORDINATES = 2;

export type MeshShape = {
  readonly window: PixelWindow;
  readonly components: number;
  readonly patched: boolean;
  readonly stripes: Stripes | undefined;
};

type Operation = (...values: number[]) => number;

export type MeshMachine = {
  readonly vertices: Float64Array;
  readonly corners: Float64Array;
  readonly values: Float64Array;
  readonly owners: Int32Array;
  readonly beginPatch: Operation;
  readonly draw: Operation;
  readonly drawStrip: Operation;
  readonly flush: Operation;
  readonly painted: () => PixelWindow;
};

let compiled: WebAssembly.Module | undefined;

export function startMesh(
  { window, components, patched, stripes }: MeshShape,
  vertexCount: number,
  charge: WorkCharge,
): MeshMachine {
  const exports = instantiate(charge);
  const operation = (name: string) => operationNamed(exports, name);
  const { memory } = exports;
  if (!(memory instanceof WebAssembly.Memory)) throw unexpectedModule();
  const { left, top, right, bottom } = window;
  const end = operation('arrange')(
    left,
    top,
    right,
    bottom,
    components,
    patched ? 1 : 0,
    vertexCount,
    stripes?.index ?? 0,
    stripes?.count ?? 1,
    stripes?.offset ?? 0,
  );
  growTo(memory, end);
  const pixels = Math.max(0, right - left) * Math.max(0, bottom - top);
  const vertexValues = patched ? PATCH_VERTEX_VALUES : COORDINATES + components;
  const doubles = (address: string, length: number) =>
    new Float64Array(memory.buffer, operation(address)(), length);
  const side = (name: string) => operation(`painted_${name}`);
  const sides = [side('left'), side('top'), side('right'), side('bottom')] as const;
  return {
    vertices: doubles('vertices_address', vertexCount * vertexValues),
    corners: doubles('corners_address', PATCH_CORNERS * components),
    values: doubles('values_address', pixels * components),
    owners: new Int32Array(memory.buffer, operation('owners_address')(), pixels),
    beginPatch: operation('begin_patch'),
    draw: operation('draw'),
    drawStrip: operation('draw_strip'),
    flush: operation('flush'),
    painted: () => ({ left: sides[0](), top: sides[1](), right: sides[2](), bottom: sides[3]() }),
  };
}

function instantiate(charge: WorkCharge): Readonly<Record<string, unknown>> {
  compiled ??= new WebAssembly.Module(Uint8Array.fromBase64(MESH_CODE));
  return new WebAssembly.Instance(compiled, { env: { charge } }).exports;
}

function growTo(memory: WebAssembly.Memory, bytes: number): void {
  const missing = Math.ceil(bytes / PAGE_BYTES) - memory.buffer.byteLength / PAGE_BYTES;
  if (missing <= 0) return;
  try {
    memory.grow(missing);
  } catch (error) {
    throw new RasterError('No se pudo reservar la memoria de la malla', { cause: error });
  }
}

function operationNamed(exports: Readonly<Record<string, unknown>>, name: string): Operation {
  const exported = exports[name];
  if (typeof exported !== 'function') throw unexpectedModule();
  return exported as Operation;
}

function unexpectedModule(): RasterError {
  return new RasterError('El módulo de mallas no exporta lo que se esperaba');
}
