import { totalmem } from 'node:os';
import { cpus, platform, release } from 'node:os';
import { join } from 'node:path';
import { buildCorpus } from '../tests/cold/corpus.ts';

const DEFAULT_PASSES = 9;
const DEFAULT_SIDE = 1000;
const DEFAULT_DOCUMENTS = ['texto', 'vectorial', 'escaneo'];
const READY_MARKER = 'TartesoPDF listo en ';
const TRIAL_TIMEOUT_MS = 20_000;
const ROOT = join(import.meta.dir, '..');

type Trial = {
  readonly readyMs: number;
  readonly openMs: number;
  readonly pageMs: number;
  readonly totalMs: number;
  readonly renderMs: number;
};

type Stats = {
  readonly name: string;
  readonly ready: readonly number[];
  readonly open: readonly number[];
  readonly page: readonly number[];
  readonly render: readonly number[];
  readonly total: readonly number[];
};

function argumentValue(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  return process.argv[index + 1];
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

function format(value: number): string {
  return value.toFixed(1).replace('.', ',');
}

async function waitForUrl(child: ReturnType<typeof Bun.spawn>): Promise<string> {
  const stdout = child.stdout;
  if (stdout === null || stdout === undefined || typeof stdout === 'number') {
    throw new Error('El proceso hijo no expone la salida estándar');
  }
  const reader = stdout.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = performance.now() + TRIAL_TIMEOUT_MS;
  for (;;) {
    if (performance.now() > deadline) {
      child.kill();
      throw new Error('El visor tardó demasiado en arrancar');
    }
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    const lineEnd = text.indexOf('\n');
    if (lineEnd >= 0) {
      const line = text.slice(0, lineEnd);
      if (line.startsWith(READY_MARKER)) {
        reader.releaseLock();
        return line.slice(READY_MARKER.length).trim();
      }
    }
  }
  const stderr = child.stderr;
  let details = '';
  if (stderr !== null && typeof stderr !== 'number') {
    details = await new Response(stderr).text();
  }
  throw new Error(`El visor terminó antes de estar listo: ${details}`);
}

async function measureOnce(name: string, bytes: Uint8Array, side: number): Promise<Trial> {
  const started = performance.now();
  const child = Bun.spawn({
    cmd: [process.execPath, join(ROOT, 'viewer', 'main.ts')],
    cwd: ROOT,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  try {
    const urlText = await waitForUrl(child);
    const readyMs = performance.now() - started;
    const ready = new URL(urlText);
    const origin = ready.origin;
    const token = new URLSearchParams(ready.hash.slice(1)).get('token') ?? '';
    const openStart = performance.now();
    const upload = await fetch(`${origin}/api/documents`, {
      method: 'POST',
      headers: {
        Origin: origin,
        'X-Tarteso-Token': token,
        'X-Document-Name': encodeURIComponent(`${name}.pdf`),
        'Content-Type': 'application/pdf',
      },
      body: bytes,
    });
    if (!upload.ok) throw new Error(`No se pudo abrir ${name}: ${upload.status}`);
    const summary: unknown = await upload.json();
    if (
      typeof summary !== 'object' ||
      summary === null ||
      !('id' in summary) ||
      typeof summary.id !== 'string'
    ) {
      throw new Error('Respuesta de apertura no válida');
    }
    const openMs = performance.now() - openStart;
    const pageStart = performance.now();
    const page = await fetch(`${origin}/api/documents/${summary.id}/pages/0?side=${side}`, {
      headers: { 'X-Tarteso-Token': token },
    });
    const pixels = await page.arrayBuffer();
    if (!page.ok || pixels.byteLength === 0) {
      throw new Error(`No se pudo dibujar la página de ${name}: ${page.status}`);
    }
    const pageMs = performance.now() - pageStart;
    const renderMs = Number(page.headers.get('x-render-ms') ?? '0');
    return {
      readyMs,
      openMs,
      pageMs,
      totalMs: performance.now() - started,
      renderMs,
    };
  } finally {
    child.kill();
    await child.exited;
  }
}

async function main(): Promise<void> {
  const passes = Number(argumentValue('--pasadas') ?? DEFAULT_PASSES);
  const side = Number(argumentValue('--lado') ?? DEFAULT_SIDE);
  const requested = (argumentValue('--docs') ?? DEFAULT_DOCUMENTS.join(','))
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (!Number.isInteger(passes) || passes < 1)
    throw new Error('--pasadas debe ser un entero positivo');
  if (!Number.isInteger(side) || side < 32) throw new Error('--lado debe ser un entero válido');
  const corpus = buildCorpus();
  const selected = requested.map((name) => {
    const entry = corpus.find((item) => item.name === name);
    if (entry === undefined) throw new Error(`No existe el documento de medición ${name}`);
    return entry;
  });
  const processor =
    cpus()[0]?.model ?? process.env.PROCESSOR_IDENTIFIER ?? 'procesador desconocido';
  const memoryGiB = (totalmem() / 1024 ** 3).toFixed(1).replace('.', ',');
  process.stdout.write(
    `Medición en frío del visor — TartesoPDF\n` +
      `Máquina: ${processor}, ${memoryGiB} GiB, ${platform()} ${release()}\n` +
      `Bun: ${Bun.version}. Lado: ${side} px. Pasadas por documento: ${passes}\n` +
      `Cada pasada arranca un proceso nuevo, abre el documento por HTTP y pide la página 1.\n\n`,
  );
  process.stdout.write('Calentando…\n');
  await measureOnce(selected[0]?.name ?? 'texto', selected[0]?.bytes ?? new Uint8Array(), side);
  const results: Stats[] = [];
  for (const entry of selected) {
    const trials: Trial[] = [];
    for (let pass = 0; pass < passes; pass += 1) {
      trials.push(await measureOnce(entry.name, entry.bytes, side));
    }
    results.push({
      name: entry.name,
      ready: trials.map((trial) => trial.readyMs),
      open: trials.map((trial) => trial.openMs),
      page: trials.map((trial) => trial.pageMs),
      render: trials.map((trial) => trial.renderMs),
      total: trials.map((trial) => trial.totalMs),
    });
  }
  process.stdout.write(
    'Mediana en ms de cada fase (arranque listo, abrir, página HTTP, dibujo del motor, total):\n',
  );
  process.stdout.write('Documento      Listo   Abrir  Página  Motor  Total\n');
  for (const result of results) {
    process.stdout.write(
      `${result.name.padEnd(12)} ${format(median(result.ready)).padStart(6)} ${format(median(result.open)).padStart(7)} ${format(median(result.page)).padStart(7)} ${format(median(result.render)).padStart(6)} ${format(median(result.total)).padStart(6)}\n`,
    );
  }
}

await main();
