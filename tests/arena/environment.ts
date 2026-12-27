import { cpus, totalmem } from 'node:os';

const BYTES_PER_GIB = 2 ** 30;

export class MeasureError extends Error {
  override readonly name = 'MeasureError';
}

function hasNumpy(python: string): boolean {
  return Bun.spawnSync([python, '-c', 'import numpy']).exitCode === 0;
}

export function numpyRunner(): readonly string[] {
  const python = Bun.which('python3') ?? Bun.which('python');
  if (python !== null && hasNumpy(python)) return [python];
  const uv = Bun.which('uv');
  if (uv !== null) return [uv, 'run', '--no-project', '--with', 'numpy', 'python'];
  throw new MeasureError('la medición necesita uv o un Python con numpy instalado');
}

function sysctlValue(name: string): string | undefined {
  const result = Bun.spawnSync(['sysctl', '-n', name]);
  if (result.exitCode !== 0) return undefined;
  const value = result.stdout.toString().trim();
  return value.length > 0 ? value : undefined;
}

export function machineDescription(): string {
  if (process.platform === 'darwin') {
    const cpu = sysctlValue('machdep.cpu.brand_string');
    const memory = sysctlValue('hw.memsize');
    const bytes = memory === undefined ? Number.NaN : Number(memory);
    if (cpu !== undefined && Number.isFinite(bytes)) {
      return `${cpu}, ${Math.floor(bytes / BYTES_PER_GIB)} GB`;
    }
  }
  const cpu = cpus()[0]?.model ?? 'CPU desconocida';
  return `${cpu}, ${Math.floor(totalmem() / BYTES_PER_GIB)} GB`;
}

export function arenaCommit(arenaPath: string): string {
  const result = Bun.spawnSync(['git', '-C', arenaPath, 'rev-parse', 'HEAD']);
  if (result.exitCode !== 0) return 'desconocido';
  const commit = result.stdout.toString().trim();
  return commit.length > 0 ? commit : 'desconocido';
}
