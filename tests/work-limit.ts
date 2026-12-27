import type { WorkCharge } from '../src/raster/coverage.ts';
import { RasterError } from '../src/raster/raster-error.ts';

export function workLimit(units: number): WorkCharge {
  let remaining = units;
  return (spent) => {
    remaining -= spent;
    if (remaining < 0) throw new RasterError('Se superó el tope de trabajo de la prueba');
  };
}
