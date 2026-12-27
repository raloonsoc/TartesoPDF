export type PixelSource = {
  sample(x: number, y: number, out: Float64Array): void;
};
