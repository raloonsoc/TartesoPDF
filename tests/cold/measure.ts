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
import { ColdError, parseColdArguments } from './arguments.ts';
import { buildCorpus } from './corpus.ts';
import { classifyDraw, type ColdRun } from './draw.ts';
import {
  type DocumentMeasurement,
  type DocumentSet,
  documentsWithoutMeasurement,
  formatColdReport,
} from './format.ts';
import { type CpuProfile, groupProfiles, isUsableProfile, parseCpuProfile } from './profile.ts';
import { withProfilingDirectory } from './profiling-directory.ts';

const ROOT = resolve(import.meta.dir, '../..');
const BINARY_PATH = join(ROOT, 'dist/tartesopdf');
const ENTRY_POINT = 'src/cli/main.ts';
const RUN_LIMIT_MS = 120_000;
const PROFILE_INTERVAL_MICROSECONDS = 100;

type Target = {
  readonly label: string;
  readonly path: string;
  readonly set: DocumentSet;
};

type Session = {
  readonly directory: string;
  readonly longSide: number;
  readonly environment: Record<string, string | undefined>;
};

function drawPage(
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

function prepareTargets(directory: string, extraFiles: readonly string[]): readonly Target[] {
  const targets: Target[] = buildCorpus().map(({ name, set, bytes }) => {
    const path = join(directory, `${name}.pdf`);
    writeFileSync(path, bytes);
    return { label: name, path, set };
  });
  for (const file of extraFiles) {
    const path = resolve(file);
    if (!existsSync(path)) throw new ColdError(`no existe ${file}`);
    targets.push({ label: basename(path), path, set: 'extra' });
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
      '--bytecode',
      '--format=esm',
      '--minify-syntax',
      '--minify-whitespace',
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
): Promise<readonly CpuProfile[]> {
  const usable: CpuProfile[] = [];
  for (let run = 0; run < runs; run += 1) {
    const output = join(session.directory, 'perfil');
    mkdirSync(output);
    const draw = classifyDraw(
      await drawPage(binary, target, session, {
        ...session.environment,
        BUN_OPTIONS: `--cpu-prof --cpu-prof-dir=${output} --cpu-prof-interval=${PROFILE_INTERVAL_MICROSECONDS}`,
      }),
    );
    if (draw.kind === 'complete') {
      for (const file of readdirSync(output)) {
        const profile = parseCpuProfile(readFileSync(join(output, file), 'utf8'));
        if (isUsableProfile(profile)) usable.push(profile);
      }
    }
    rmSync(output, { recursive: true });
  }
  return usable;
}

type Tally = {
  readonly runs: ColdRun[];
  partials: number;
  failures: number;
};

async function measure(session: Session, profilingDirectory: string): Promise<void> {
  const options = parseColdArguments(process.argv.slice(2));
  const loadStart = loadavg()[0] ?? 0;
  const targets = prepareTargets(session.directory, options.extraFiles);
  const profilingBinary = buildProfilingBinary(profilingDirectory);
  const [first] = targets;
  if (first === undefined) throw new ColdError('no hay documentos que medir');
  const firstLaunch = await drawPage(BINARY_PATH, first, session);
  await drawPage(profilingBinary, first, session);
  const startup: number[] = [];
  const measured = targets.map((target) => {
    const tally: Tally = { runs: [], partials: 0, failures: 0 };
    return { target, tally };
  });
  for (let run = 0; run < options.runs; run += 1) {
    startup.push((await runProcess([BINARY_PATH], RUN_LIMIT_MS, session.environment)).wallSeconds);
    for (const { target, tally } of measured) {
      const draw = classifyDraw(await drawPage(BINARY_PATH, target, session));
      if (draw.kind === 'complete') tally.runs.push(draw.run);
      else if (draw.kind === 'partial') tally.partials += 1;
      else tally.failures += 1;
    }
  }
  const documents: DocumentMeasurement[] = [];
  for (const { target, tally } of measured) {
    const profiles = await profileTarget(profilingBinary, target, session, options.profileRuns);
    documents.push({
      label: target.label,
      set: target.set,
      ...tally,
      profiles: { valid: profiles.length, total: options.profileRuns },
      totals: groupProfiles(profiles),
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
  const lost = documentsWithoutMeasurement(documents);
  if (lost.length > 0) {
    throw new ColdError(`sin ejecuciones o perfiles utilizables: ${lost.join(', ')}`);
  }
}

async function main(): Promise<void> {
  const { longSide } = parseColdArguments(process.argv.slice(2));
  if (!existsSync(BINARY_PATH)) {
    throw new ColdError('falta dist/tartesopdf: ejecuta `just build` antes de medir');
  }
  const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-frio-'));
  try {
    const { BUN_OPTIONS: _, ...environment } = process.env;
    const session: Session = { directory, longSide, environment };
    await withProfilingDirectory(ROOT, (profiling) => measure(session, profiling));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
