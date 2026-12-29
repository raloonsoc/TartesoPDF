import { type MeshBytes, MeshBitReader, type StreamedMesh } from './mesh-data.ts';

const BUFFER_BYTES = 256 * 1024;

export class MeshRecords {
  private readonly buffer = new Uint8Array(BUFFER_BYTES);
  private start = 0;
  private end = 0;
  readonly reader: MeshBitReader;

  constructor(
    private readonly source: MeshBytes,
    mesh: StreamedMesh,
  ) {
    this.reader = new MeshBitReader(this.buffer, mesh.format);
  }

  get leftover(): number {
    return this.end - this.start;
  }

  has(size: number): boolean {
    if (this.leftover >= size) return true;
    this.buffer.copyWithin(0, this.start, this.end);
    this.end -= this.start;
    this.start = 0;
    while (this.end < size) {
      const length = this.source.read(this.buffer.subarray(this.end));
      if (length === 0) return false;
      this.end += length;
    }
    return true;
  }

  seekRecord(): void {
    this.reader.seek(this.start);
  }

  skip(size: number): void {
    this.start += size;
  }
}

export type MeshSink = {
  reserveVertices(count: number): Float64Array;
  draw(a: number, b: number, c: number): void;
  drawStrip(above: number, below: number, cells: number): void;
  beginPatch(corners: Float64Array): void;
};

export type MeshRange = {
  low: number;
  high: number;
};

export function writeColors(
  mesh: StreamedMesh,
  raw: Float32Array,
  from: number,
  target: Float64Array,
  to: number,
  range: MeshRange,
): void {
  const { components, palette } = mesh;
  const highest = palette === undefined ? 0 : palette.length / components - 1;
  const entry =
    palette === undefined ? 0 : Math.min(highest, Math.max(0, Math.round(raw[from] ?? 0)));
  for (let index = 0; index < components; index++) {
    const value =
      palette === undefined
        ? (raw[from + index] ?? 0)
        : Math.fround(palette[entry * components + index] ?? 0);
    target[to + index] = value;
    if (value < range.low) range.low = value;
    if (value > range.high) range.high = value;
  }
}
