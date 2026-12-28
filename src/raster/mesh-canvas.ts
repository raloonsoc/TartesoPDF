import type { WorkCharge } from './coverage.ts';
import {
  EDGE_TOLERANCE_PIXELS,
  isHidden,
  MESH_PIXEL_WORK,
  MINIMUM_DOUBLE_AREA,
  type PixelWindow,
} from './mesh.ts';
import { RasterError } from './raster-error.ts';
import { paintsRow, type Stripes, type Surface } from './surface.ts';

const MAX_MESH_CANVAS_BYTES = 512 * 1024 * 1024;
const TRIANGLE_WORK = 32;
const WORK_BATCH = 1 << 16;

export class MeshCanvas {
  private readonly width: number;
  private readonly rows: Pick<Surface, 'stripes'>;
  private readonly owners: Int32Array;
  private readonly values: Float64Array;
  private readonly parameters: Float32Array;
  private corners: Float64Array | undefined = undefined;
  private group = 1;
  private pendingWork = 0;
  private cells = 0;
  private left = Number.POSITIVE_INFINITY;
  private top = Number.POSITIVE_INFINITY;
  private right = Number.NEGATIVE_INFINITY;
  private bottom = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly window: PixelWindow,
    private readonly components: number,
    patched: boolean,
    private readonly charge: WorkCharge,
    stripes?: Stripes,
  ) {
    this.rows = { stripes };
    this.width = Math.max(0, window.right - window.left);
    const pixels = this.width * Math.max(0, window.bottom - window.top);
    if (!MeshCanvas.fits(window, components, patched)) {
      throw new RasterError('La malla necesita más memoria de la admitida para esta página');
    }
    charge(pixels * MESH_PIXEL_WORK);
    this.owners = new Int32Array(pixels);
    this.values = new Float64Array(pixels * components);
    this.parameters = new Float32Array(patched ? pixels * 2 : 0);
  }

  static fits(window: PixelWindow, components: number, patched: boolean): boolean {
    const pixels =
      Math.max(0, window.right - window.left) * Math.max(0, window.bottom - window.top);
    return pixels * (4 + 8 * components + (patched ? 8 : 0)) <= MAX_MESH_CANVAS_BYTES;
  }

  get visitedCells(): number {
    return this.cells;
  }

  get retainedBytes(): number {
    return this.owners.byteLength + this.values.byteLength + this.parameters.byteLength;
  }

  get painted(): PixelWindow {
    const { left, top, right, bottom } = this;
    if (!(right > left)) return { left: 0, top: 0, right: 0, bottom: 0 };
    return { left, top, right, bottom };
  }

  beginPatch(corners: Float64Array): void {
    this.corners = corners;
    this.group++;
  }

  flush(): void {
    this.charge(this.pendingWork);
    this.pendingWork = 0;
  }

  read(column: number, row: number, out: Float64Array): boolean {
    const { window } = this;
    if (column < window.left || column >= window.right) return false;
    if (row < window.top || row >= window.bottom) return false;
    const pixel = (row - window.top) * this.width + column - window.left;
    if (this.owners[pixel] === 0) return false;
    const start = pixel * this.components;
    for (let index = 0; index < this.components; index++) {
      out[index] = this.values[start + index] ?? 0;
    }
    return true;
  }

  draw(vertices: Float64Array, a: number, b: number, c: number): void {
    const ax = vertices[a] ?? 0;
    const ay = vertices[a + 1] ?? 0;
    const bx = vertices[b] ?? 0;
    const by = vertices[b + 1] ?? 0;
    const cx = vertices[c] ?? 0;
    const cy = vertices[c + 1] ?? 0;
    this.pendingWork += TRIANGLE_WORK;
    if (this.pendingWork >= WORK_BATCH) this.flush();
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (!(Math.abs(area) > MINIMUM_DOUBLE_AREA)) return;
    const { window } = this;
    const left = Math.max(window.left, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const right = Math.min(window.right, Math.floor(Math.max(ax, bx, cx) - 0.5) + 1);
    if (!(right > left)) return;
    const top = Math.max(window.top, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const bottom = Math.min(window.bottom, Math.floor(Math.max(ay, by, cy) - 0.5) + 1);
    if (!(bottom > top)) return;
    this.cells += (right - left) * (bottom - top);
    this.pendingWork += (right - left) * (bottom - top) * MESH_PIXEL_WORK;
    if (this.pendingWork >= WORK_BATCH) this.flush();
    const sign = area > 0 ? 1 : -1;
    const slackAb = -EDGE_TOLERANCE_PIXELS * Math.hypot(bx - ax, by - ay);
    const slackBc = -EDGE_TOLERANCE_PIXELS * Math.hypot(cx - bx, cy - by);
    const slackCa = -EDGE_TOLERANCE_PIXELS * Math.hypot(ax - cx, ay - cy);
    for (let row = top; row < bottom; row++) {
      if (!paintsRow(this.rows, row)) continue;
      const y = row + 0.5;
      const start = (row - window.top) * this.width - window.left;
      for (let column = left; column < right; column++) {
        const x = column + 0.5;
        const edgeAb = (bx - ax) * (y - ay) - (by - ay) * (x - ax);
        if (sign * edgeAb < slackAb) continue;
        const edgeBc = (cx - bx) * (y - by) - (cy - by) * (x - bx);
        if (sign * edgeBc < slackBc) continue;
        const edgeCa = (ax - cx) * (y - cy) - (ay - cy) * (x - cx);
        if (sign * edgeCa < slackCa) continue;
        const pixel = start + column;
        if (this.corners === undefined) {
          const weightB = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
          const weightC = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
          this.shadeTriangle(pixel, vertices, a, b, c, weightB, weightC);
        } else {
          const u =
            (edgeBc * (vertices[a + 2] ?? 0) +
              edgeCa * (vertices[b + 2] ?? 0) +
              edgeAb * (vertices[c + 2] ?? 0)) /
            area;
          const v =
            (edgeBc * (vertices[a + 3] ?? 0) +
              edgeCa * (vertices[b + 3] ?? 0) +
              edgeAb * (vertices[c + 3] ?? 0)) /
            area;
          if (this.owners[pixel] === this.group && isHidden(this.parameters, pixel, u, v)) continue;
          this.shadePatch(pixel, this.corners, u, v);
        }
        this.owners[pixel] = this.group;
        if (column < this.left) this.left = column;
        if (column >= this.right) this.right = column + 1;
        if (row < this.top) this.top = row;
        if (row >= this.bottom) this.bottom = row + 1;
      }
    }
  }

  private shadeTriangle(
    pixel: number,
    vertices: Float64Array,
    a: number,
    b: number,
    c: number,
    weightB: number,
    weightC: number,
  ): void {
    const weightA = 1 - weightB - weightC;
    const start = pixel * this.components;
    for (let index = 0; index < this.components; index++) {
      this.values[start + index] =
        weightA * (vertices[a + 2 + index] ?? 0) +
        weightB * (vertices[b + 2 + index] ?? 0) +
        weightC * (vertices[c + 2 + index] ?? 0);
    }
  }

  private shadePatch(
    pixel: number,
    corners: Float64Array,
    parameterU: number,
    parameterV: number,
  ): void {
    this.parameters[2 * pixel] = parameterU;
    this.parameters[2 * pixel + 1] = parameterV;
    const u = this.parameters[2 * pixel] ?? 0;
    const v = this.parameters[2 * pixel + 1] ?? 0;
    const { components } = this;
    const start = pixel * components;
    for (let index = 0; index < components; index++) {
      this.values[start + index] =
        (1 - u) * (1 - v) * (corners[index] ?? 0) +
        (1 - u) * v * (corners[components + index] ?? 0) +
        u * v * (corners[2 * components + index] ?? 0) +
        u * (1 - v) * (corners[3 * components + index] ?? 0);
    }
  }
}
