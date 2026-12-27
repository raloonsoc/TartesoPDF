import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { cpus, loadavg, tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { machineDescription } from '../arena/environment.ts';
import { type ProcessResult, runProcess } from '../arena/process.ts';
import { parseProtocolTimings } from '../arena/report.ts';
import { ColdError, parseColdArguments } from './arguments.ts';
import { buildCorpus } from './corpus.ts';
import { type ColdRun, type DocumentMeasurement, formatColdReport } from './format.ts';
import { type CpuProfile, groupProfiles, parseCpuProfile, type ProfileTotals } from './profile.ts';

const ROOT = resolve(import.meta.dir, '../..');
const BINARY_PATH = join(ROOT, 'dist/tartesopdf');
const ENTRY_POINT = 'src/cli/main.ts';
const RUN_LIMIT_MS = 120_000;
const PROFILE_INTERVAL_MICROSECONDS = 100;

type Target = {
  readonly label: string;
  readonly path: string;
  readonly fromCorpus: boolean;
};

type Session = {
  readonly directory: string;
  readonly longSide: number;
  readonly environment: Record<string, string | undefined>;
};

function draw(
  binary: string,
  target: Target,
  session: Session,
  environment = session.environment,
): Promise<ProcessResult> {
  const prefix = join(session.directory, 'pagina');
  return runProcess(
    [binary, target.path, String(session.longSide), prefix, '1'],
    RUN_LIMIT_MS,
    environment,
  );
}

function coldRun(result: ProcessResult): ColdRun | undefined {
  const { openSeconds, pageSeconds } = parseProtocolTimings(result.stdout);
  if (result.exitCode !== 0 || openSeconds === undefined || pageSeconds === undefined) {
    return undefined;
  }
  return { wall: result.wallSeconds, open: openSeconds, page: pageSeconds };
}

function prepareTargets(directory: string, extraFiles: readonly string[]): readonly Target[] {
  const targets: Target[] = buildCorpus().map(({ name, bytes }) => {
    const path = join(directory, `${name}.pdf`);
    writeFileSync(path, bytes);
    return { label: name, path, fromCorpus: true };
  });
  for (const file of extraFiles) {
    const path = resolve(file);
    if (!existsSync(path)) throw new ColdError(`no existe ${file}`);
    targets.push({ label: basename(path), path, fromCorpus: false });
  }
  return targets;
}

function buildProfilingBinary(directory: string): string {
  const binary = join(directory, 'tartesopdf-perfil');
  const result = Bun.spawnSync(
    [
      process.execPath,
      'build',
      '--compile',
      '--minify',
      '--sourcemap',
      '--outfile',
      binary,
      ENTRY_POINT,
    ],
    { cwd: ROOT },
  );
  if (result.exitCode !== 0) {
    throw new ColdError(`no se puede compilar el binario de perfil: ${result.stderr.toString()}`);
  }
  return binary;
}

async function profileTarget(
  binary: string,
  target: Target,
  session: Session,
  runs: number,
): Promise<ProfileTotals> {
  const profiles: CpuProfile[] = [];
  for (let run = 0; run < runs; run += 1) {
    const output = join(session.directory, 'perfil');
    mkdirSync(output);
    await draw(binary, target, session, {
      ...session.environment,
      BUN_OPTIONS: `--cpu-prof --cpu-prof-dir=${output} --cpu-prof-interval=${PROFILE_INTERVAL_MICROSECONDS}`,
    });
    for (const file of readdirSync(output)) {
      profiles.push(parseCpuProfile(readFileSync(join(output, file), 'utf8')));
    }
    rmSync(output, { recursive: true });
  }
  return groupProfiles(profiles);
}

async function main(): Promise<void> {
  const options = parseColdArguments(process.argv.slice(2));
  if (!existsSync(BINARY_PATH)) {
    throw new ColdError('falta dist/tartesopdf: ejecuta `just build` antes de medir');
  }
  const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-frio-'));
  try {
    const loadStart = loadavg()[0] ?? 0;
    const { BUN_OPTIONS: _, ...environment } = process.env;
    const session: Session = { directory, longSide: options.longSide, environment };
    const targets = prepareTargets(directory, options.extraFiles);
    const profilingBinary = buildProfilingBinary(directory);
    const [first] = targets;
    if (first === undefined) throw new ColdError('no hay documentos que medir');
    const firstLaunch = await draw(BINARY_PATH, first, session);
    await draw(profilingBinary, first, session);
    const startup: number[] = [];
    const runs = targets.map((): ColdRun[] => []);
    for (let run = 0; run < options.runs; run += 1) {
      startup.push((await runProcess([BINARY_PATH], RUN_LIMIT_MS, environment)).wallSeconds);
      for (const [index, target] of targets.entries()) {
        const measured = coldRun(await draw(BINARY_PATH, target, session));
        if (measured !== undefined) runs[index]?.push(measured);
      }
    }
    const documents: DocumentMeasurement[] = [];
    for (const [index, target] of targets.entries()) {
      const measured = runs[index] ?? [];
      documents.push({
        label: target.label,
        fromCorpus: target.fromCorpus,
        runs: measured,
        failures: options.runs - measured.length,
        totals: await profileTarget(profilingBinary, target, session, options.profileRuns),
      });
    }
    process.stdout.write(
      formatColdReport({
        machine: machineDescription(),
        bunVersion: Bun.version,
        longSide: options.longSide,
        loadStart,
        loadEnd: loadavg()[0] ?? 0,
        processorCount: cpus().length,
        profileRuns: options.profileRuns,
        startup,
        firstLaunchSeconds: firstLaunch.wallSeconds,
        documents,
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
