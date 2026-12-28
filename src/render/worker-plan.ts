const MAX_WORKERS = 8;
const MIN_USEFUL_WORKERS = 2;
const WORKER_BASE_BYTES = 256 * 1024 * 1024;
const MAX_RESIDENT_BYTES = 4 * 1024 * 1024 * 1024;
const MACHINE_MEMORY_SHARE = 4;

export type WorkerPlan = {
  readonly cores: number;
  readonly residentBytes: number;
  readonly ceilingBytes: number;
  readonly surfaceBytes: number;
  readonly wanted?: number | undefined;
};

export function residentCeiling(machineBytes: number): number {
  return Math.min(MAX_RESIDENT_BYTES, Math.floor(machineBytes / MACHINE_MEMORY_SHARE));
}

export function planWorkers(plan: WorkerPlan): number {
  const bytesPerWorker = WORKER_BASE_BYTES + plan.surfaceBytes;
  const affordable = Math.floor((plan.ceilingBytes - plan.residentBytes) / bytesPerWorker);
  const wanted = plan.wanted ?? MAX_WORKERS;
  if (!Number.isInteger(wanted)) return 0;
  const count = Math.min(wanted, MAX_WORKERS, plan.cores - 1, affordable);
  return count >= MIN_USEFUL_WORKERS ? count : 0;
}
