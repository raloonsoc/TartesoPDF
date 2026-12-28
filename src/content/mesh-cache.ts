import type { PdfStream } from '../cos/objects.ts';
import type { MeshGeometry, ParsedMesh } from './mesh-data.ts';

export const MAX_CACHED_MESHES = 1024;
const MAX_CACHED_MESH_BYTES = 64 * 1024 * 1024;

type Entry = {
  readonly palette: Float64Array | undefined;
  readonly parsed: ParsedMesh;
  readonly bytes: number;
};

export class MeshCache {
  private readonly entries = new Map<PdfStream, Entry>();
  private bytes = 0;

  find(
    stream: PdfStream,
    components: number,
    palette: Float64Array | undefined,
  ): ParsedMesh | undefined {
    const entry = this.entries.get(stream);
    if (entry === undefined || !samePalette(entry.palette, palette)) return undefined;
    return entry.parsed.geometry.components === components ? entry.parsed : undefined;
  }

  remember(stream: PdfStream, palette: Float64Array | undefined, parsed: ParsedMesh): void {
    const bytes = retainedBytes(parsed.geometry) + (palette?.buffer.byteLength ?? 0);
    if (bytes > MAX_CACHED_MESH_BYTES) return;
    this.bytes -= this.entries.get(stream)?.bytes ?? 0;
    this.entries.delete(stream);
    if (this.entries.size >= MAX_CACHED_MESHES || this.bytes + bytes > MAX_CACHED_MESH_BYTES) {
      this.entries.clear();
      this.bytes = 0;
    }
    this.entries.set(stream, { palette, parsed, bytes });
    this.bytes += bytes;
  }
}

function retainedBytes(geometry: MeshGeometry): number {
  if (geometry.kind === 'streamed') return 0;
  const indices = geometry.kind === 'triangles' ? geometry.indices.buffer.byteLength : 0;
  return geometry.points.buffer.byteLength + geometry.values.buffer.byteLength + indices;
}

function samePalette(a: Float64Array | undefined, b: Float64Array | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
