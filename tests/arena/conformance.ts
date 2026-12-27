import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { formatSuiteReport, parseSuiteOutput } from './conformance-report.ts';
import { arenaCommit, MeasureError, machineDescription, numpyRunner } from './environment.ts';
import { runProcess } from './process.ts';

const BINARY_PATH = resolve(import.meta.dir, '../../dist/tartesopdf');
const BRIDGE_SCRIPT = resolve(import.meta.dir, 'conformance.py');
const STABILITY_FLAG = '--estabilidad';
const INVENTORY_FLAG = '--solo-inventario';
const CONCURRENCY = 3;
const SUITE_LIMIT_MS = 3_600_000;
const USAGE = `uso: bun tests/arena/conformance.ts RUTA_ARENA [${STABILITY_FLAG}]`;

const SUITE_TITLES = {
  conformidad: 'Conformidad',
  estabilidad: 'Estabilidad',
} as const;
type SuiteName = keyof typeof SUITE_TITLES;

async function runBridge(
  arenaPath: string,
  suite: SuiteName,
  extra: readonly string[],
): Promise<string> {
  const result = await runProcess(
    [
      ...numpyRunner(),
      '-B',
      BRIDGE_SCRIPT,
      arenaPath,
      BINARY_PATH,
      suite,
      String(CONCURRENCY),
      ...extra,
    ],
    SUITE_LIMIT_MS,
  );
  if (result.timedOut) throw new MeasureError(`la medición de ${suite} no ha terminado a tiempo`);
  if (result.exitCode !== 0) {
    throw new MeasureError(`la medición de ${suite} ha fallado: ${result.stderr.trim()}`);
  }
  return result.stdout;
}

async function measureSuite(arenaPath: string, suite: SuiteName): Promise<string> {
  const output = await runBridge(arenaPath, suite, []);
  return formatSuiteReport(SUITE_TITLES[suite], parseSuiteOutput(output));
}

async function main(): Promise<void> {
  const [arenaArgument, flag, ...extra] = process.argv.slice(2);
  if (arenaArgument === undefined || arenaArgument.trim().length === 0) {
    throw new MeasureError(USAGE);
  }
  if ((flag !== undefined && flag !== STABILITY_FLAG) || extra.length > 0) {
    throw new MeasureError(USAGE);
  }
  if (!existsSync(join(arenaArgument, 'medir'))) {
    throw new MeasureError(`${arenaArgument} no es un clon de la arena: falta la carpeta medir`);
  }
  if (!existsSync(BINARY_PATH)) {
    throw new MeasureError('falta dist/tartesopdf: ejecuta `just build` antes de medir');
  }
  const arenaPath = resolve(arenaArgument);
  const suites: readonly SuiteName[] =
    flag === STABILITY_FLAG ? ['conformidad', 'estabilidad'] : ['conformidad'];
  for (const suite of suites) await runBridge(arenaPath, suite, [INVENTORY_FLAG]);
  process.stdout.write(
    [
      `Commit de la arena: ${arenaCommit(arenaPath)}`,
      `Máquina: ${machineDescription()}`,
      `Bun: ${Bun.version}`,
      '',
    ].join('\n'),
  );
  for (const suite of suites) {
    process.stdout.write(`\n${await measureSuite(arenaPath, suite)}`);
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
