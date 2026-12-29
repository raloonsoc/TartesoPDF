export type MeshFormat = {
  readonly bitsPerCoordinate: number;
  readonly bitsPerComponent: number;
  readonly bitsPerFlag: number;
  readonly components: number;
  readonly decode: Float64Array;
};

export type MeshBytes = {
  read(target: Uint8Array): number;
  close(): void;
  fault(): string | undefined;
  report(message: string): void;
};

export type StreamedMesh = {
  readonly kind: 'streamed';
  readonly type: 4 | 5 | 6 | 7;
  readonly components: number;
  readonly format: MeshFormat;
  readonly verticesPerRow: number;
  readonly palette: Float64Array | undefined;
  open(): MeshBytes;
};

export type StoredMeshGeometry =
  | {
      readonly kind: 'triangles';
      readonly components: number;
      readonly points: Float64Array;
      readonly values: Float32Array;
      readonly indices: Int32Array;
    }
  | {
      readonly kind: 'patches';
      readonly components: number;
      readonly points: Float64Array;
      readonly values: Float32Array;
      readonly count: number;
    };

export type MeshGeometry = StoredMeshGeometry | StreamedMesh;

export type ParsedMesh = {
  readonly geometry: MeshGeometry;
  readonly problem: string | undefined;
  readonly limited?: boolean;
};

export type StoredMesh = ParsedMesh & { readonly geometry: StoredMeshGeometry };

export const TRUNCATED_MESH = 'Los datos de la malla están truncados';
export const INVALID_MESH_FLAG = 'La malla tiene un flag no válido';

const COORDINATE_PAIRS = 2;

export class MeshBitReader {
  private readonly lows: Float64Array;
  private readonly spans: Float64Array;
  private readonly coordinateMaximum: number;
  private readonly componentMaximum: number;
  private position = 0;

  constructor(
    private readonly data: Uint8Array,
    private readonly format: MeshFormat,
  ) {
    const { decode, bitsPerCoordinate, bitsPerComponent } = format;
    const pairs = COORDINATE_PAIRS + format.components;
    this.lows = Float64Array.from({ length: pairs }, (_, pair) => decode[2 * pair] ?? 0);
    this.spans = Float64Array.from(this.lows, (low, pair) => (decode[2 * pair + 1] ?? 0) - low);
    this.coordinateMaximum = 2 ** bitsPerCoordinate - 1;
    this.componentMaximum = 2 ** bitsPerComponent - 1;
  }

  remainingBits(): number {
    return this.data.length * 8 - this.position;
  }

  seek(byte: number): void {
    this.position = byte * 8;
  }

  align(): void {
    this.position = Math.ceil(this.position / 8) * 8;
  }

  readFlag(): number {
    return this.read(this.format.bitsPerFlag) & 3;
  }

  readPoint(target: Float64Array, offset: number): void {
    const width = this.format.bitsPerCoordinate;
    const maximum = this.coordinateMaximum;
    target[offset] = this.decoded(this.read(width), maximum, 0);
    target[offset + 1] = this.decoded(this.read(width), maximum, 1);
  }

  readColor(target: Float32Array, offset: number): void {
    const { bitsPerComponent: width, components } = this.format;
    const maximum = this.componentMaximum;
    for (let index = 0; index < components; index++) {
      target[offset + index] = this.decoded(this.read(width), maximum, COORDINATE_PAIRS + index);
    }
  }

  private decoded(sample: number, maximum: number, pair: number): number {
    return (this.lows[pair] ?? 0) + (sample * (this.spans[pair] ?? 0)) / maximum;
  }

  private read(width: number): number {
    let value = 0;
    if (((width | this.position) & 7) === 0) {
      const { data } = this;
      const start = this.position / 8;
      const end = start + width / 8;
      for (let at = start; at < end; at++) value = value * 256 + (data[at] ?? 0);
      this.position += width;
      return value;
    }
    let left = width;
    while (left > 0) {
      const used = this.position % 8;
      const take = Math.min(8 - used, left);
      const byte = this.data[(this.position - used) / 8] ?? 0;
      value = value * 2 ** take + ((byte >>> (8 - used - take)) & ((1 << take) - 1));
      this.position += take;
      left -= take;
    }
    return value;
  }
}
