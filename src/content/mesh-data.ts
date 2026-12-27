export type MeshFormat = {
  readonly bitsPerCoordinate: number;
  readonly bitsPerComponent: number;
  readonly bitsPerFlag: number;
  readonly components: number;
  readonly decode: Float64Array;
};

export type MeshGeometry =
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

export type ParsedMesh = {
  readonly geometry: MeshGeometry;
  readonly problem: string | undefined;
};

export const TRUNCATED_MESH = 'Los datos de la malla están truncados';
export const INVALID_MESH_FLAG = 'La malla tiene un flag no válido';

export class MeshBitReader {
  private position = 0;

  constructor(
    private readonly data: Uint8Array,
    private readonly format: MeshFormat,
  ) {}

  remainingBits(): number {
    return this.data.length * 8 - this.position;
  }

  align(): void {
    this.position = Math.ceil(this.position / 8) * 8;
  }

  readFlag(): number {
    return this.read(this.format.bitsPerFlag) & 3;
  }

  readPoint(target: Float64Array, offset: number): void {
    const width = this.format.bitsPerCoordinate;
    target[offset] = this.decoded(width, 0);
    target[offset + 1] = this.decoded(width, 1);
  }

  readColor(target: Float32Array, offset: number): void {
    const width = this.format.bitsPerComponent;
    for (let index = 0; index < this.format.components; index++) {
      target[offset + index] = this.decoded(width, 2 + index);
    }
  }

  private decoded(width: number, pair: number): number {
    const low = this.format.decode[2 * pair] ?? 0;
    const high = this.format.decode[2 * pair + 1] ?? 0;
    return low + (this.read(width) * (high - low)) / (2 ** width - 1);
  }

  private read(width: number): number {
    let value = 0;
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
