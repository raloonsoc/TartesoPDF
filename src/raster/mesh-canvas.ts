import type { WorkCharge } from './coverage.ts';
import { MESH_PIXEL_WORK, type PixelWindow } from './mesh.ts';
import { type MeshMachine, type MeshShape, startMesh } from './mesh-module.ts';
import { RasterError } from './raster-error.ts';
import type { Stripes } from './surface.ts';

const MAX_MESH_CANVAS_BYTES = 512 * 1024 * 1024;
const NOTHING_PAINTED: PixelWindow = { left: 0, top: 0, right: 0, bottom: 0 };

export class MeshCanvas {
  private readonly shape: MeshShape;
  private readonly width: number;
  private machine: MeshMachine | undefined = undefined;

  constructor(
    private readonly window: PixelWindow,
    private readonly components: number,
    patched: boolean,
    private readonly charge: WorkCharge,
    stripes?: Stripes,
  ) {
    this.shape = { window, components, patched, stripes };
    this.width = Math.max(0, window.right - window.left);
    const pixels = this.width * Math.max(0, window.bottom - window.top);
    const pixelBytes = 4 + 8 * components + (patched ? 8 : 0);
    if (!(pixels * pixelBytes <= MAX_MESH_CANVAS_BYTES)) {
      throw new RasterError('La malla necesita más memoria de la admitida para esta página');
    }
    charge(pixels * MESH_PIXEL_WORK);
  }

  get retainedBytes(): number {
    return this.machine?.owners.buffer.byteLength ?? 0;
  }

  get painted(): PixelWindow {
    const painted = this.machine?.painted() ?? NOTHING_PAINTED;
    return painted.right > painted.left ? painted : NOTHING_PAINTED;
  }

  reserveVertices(count: number): Float64Array {
    this.machine = startMesh(this.shape, count, this.charge);
    return this.machine.vertices;
  }

  beginPatch(corners: Float64Array): void {
    this.machine?.corners.set(corners);
    this.machine?.beginPatch();
  }

  draw(a: number, b: number, c: number): void {
    this.machine?.draw(a, b, c);
  }

  drawStrip(above: number, below: number, cells: number): void {
    this.machine?.drawStrip(above, below, cells);
  }

  flush(): void {
    this.machine?.flush();
  }

  read(column: number, row: number, out: Float64Array): boolean {
    const { window, machine, components } = this;
    if (machine === undefined) return false;
    if (column < window.left || column >= window.right) return false;
    if (row < window.top || row >= window.bottom) return false;
    const pixel = (row - window.top) * this.width + column - window.left;
    if (machine.owners[pixel] === 0) return false;
    const start = pixel * components;
    for (let index = 0; index < components; index++) {
      out[index] = machine.values[start + index] ?? 0;
    }
    return true;
  }
}
