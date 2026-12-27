import { concatBytes, segment, uint } from './jpx-builder.ts';

const EXPONENT = 8;
const SMALL_PRECINCT = 0x66;
const DEFAULT_PRECINCT = 0xff;
const PRECINCT_SIDE = 64;
const CODED_PACKET = [0xc0, 0x20];

export type FlatJpx = {
  readonly width: number;
  readonly height: number;
  readonly components: number;
  readonly levels: number;
};

export function buildFlatJpx({ width, height, components, levels }: FlatJpx): Uint8Array {
  const precincts = [SMALL_PRECINCT, ...new Array<number>(levels).fill(DEFAULT_PRECINCT)];
  const low = [width, height].map((side) => Math.ceil(side / 2 ** levels / PRECINCT_SIDE));
  const lowPackets = (low[0] ?? 1) * (low[1] ?? 1);
  const body: number[] = [];
  for (let component = 0; component < components; component++) {
    body.push(...CODED_PACKET, ...new Array<number>(lowPackets - 1).fill(0));
  }
  body.push(...new Array<number>(levels * components).fill(0));
  return concatBytes(
    [0xff, 0x4f],
    segment(
      0x51,
      uint(0, 2),
      uint(width, 4),
      uint(height, 4),
      uint(0, 8),
      uint(width, 4),
      uint(height, 4),
      uint(0, 8),
      uint(components, 2),
      new Array<number[]>(components).fill([7, 1, 1]).flat(),
    ),
    segment(0x52, [1, 0, 0, 1, 0], [levels, 4, 4, 0, 1], precincts),
    segment(0x5c, [0x40], new Array<number>(3 * levels + 1).fill(EXPONENT << 3)),
    segment(0x90, uint(0, 2), uint(14 + body.length, 4), [0, 1]),
    [0xff, 0x93],
    body,
    [0xff, 0xd9],
  );
}
