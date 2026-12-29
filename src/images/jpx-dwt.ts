import { type JpxModule, type Lift, LIFTS, type Samples } from './jpx-module.ts';

export type Grid = {
  readonly width: number;
  readonly height: number;
  readonly x0: number;
  readonly y0: number;
};

type Charge = (samples: number) => void;

export function synthesize(module: JpxModule, data: Samples, grid: Grid, charge: Charge): void {
  const { width, height } = grid;
  const evenColumn = grid.x0 & 1;
  const evenRow = grid.y0 & 1;
  if (width > 1) {
    for (let row = 0; row < height; row++) {
      charge(width);
      module.synthesizeRow(data, row * width, width, evenColumn);
    }
  } else if (evenColumn === 1) halve(data, height);
  if (height === 1) {
    if (evenRow === 1) halve(data, width);
    return;
  }
  const lift = (first: number, kind: Lift) => {
    for (let row = first; row < height; row += 2) {
      charge(width);
      const above = (row === 0 ? 1 : row - 1) * width;
      const below = (row === height - 1 ? height - 2 : row + 1) * width;
      module.liftRow(data, row * width, above, below, width, kind);
    }
  };
  if (data instanceof Int32Array) {
    lift(evenRow, LIFTS.update);
    lift(evenRow ^ 1, LIFTS.predict);
    return;
  }
  for (let row = 0; row < height; row++) {
    charge(width);
    module.scaleRow(data, row * width, width, ((row + evenRow) & 1) === 1);
  }
  lift(evenRow, LIFTS.delta);
  lift(evenRow ^ 1, LIFTS.gamma);
  lift(evenRow, LIFTS.beta);
  lift(evenRow ^ 1, LIFTS.alpha);
}

function halve(data: Samples, count: number): void {
  for (let index = 0; index < count; index++) data[index] = (data[index] ?? 0) / 2;
}
