export type PixelSource = {
  sample(x: number, y: number, out: Float64Array): void;
  sampleSpan?(points: Float64Array, count: number, out: Float64Array): void;
};
