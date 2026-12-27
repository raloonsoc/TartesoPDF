import { assembleModule } from '../wasm/module.ts';
import { computeBounds, countVisibleEdges, edgeXAt } from './kernel-geometry.ts';
import { MAX_KERNEL_PAGES } from './kernel-layout.ts';
import { rowFunctions } from './kernel-rows.ts';
import { sortFunctions } from './kernel-sort.ts';
import { GLOBAL_COUNT } from './kernel-state.ts';
import { sweepFunctions } from './kernel-sweep.ts';

export function assembleKernel(): Uint8Array<ArrayBuffer> {
  return assembleModule({
    imports: [{ name: 'charge', params: ['i32'], results: [] }],
    memory: { minimumPages: 1, maximumPages: MAX_KERNEL_PAGES },
    globals: GLOBAL_COUNT,
    functions: [
      edgeXAt,
      computeBounds,
      countVisibleEdges,
      ...sortFunctions,
      ...sweepFunctions,
      ...rowFunctions,
    ],
  });
}
