export type ScaleRequest = {
  readonly width: number;
  readonly height: number;
  readonly reduceFrom?: number | undefined;
};

export const MIN_REDUCED_PIXELS = 1 << 23;

export function halvingsFor(
  width: number,
  height: number,
  request: ScaleRequest,
  limit: number,
): number {
  let halvings = 0;
  while (
    halvings < limit &&
    width >= request.width * 2 ** (halvings + 1) &&
    height >= request.height * 2 ** (halvings + 1)
  ) {
    halvings += 1;
  }
  return halvings;
}
