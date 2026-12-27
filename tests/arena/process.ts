const KILL_GRACE_MS = 3_000;
export const MILLISECONDS_PER_SECOND = 1_000;

export type ProcessResult = {
  readonly exitCode: number | null;
  readonly signaled: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly wallSeconds: number;
};

export async function runProcess(
  args: readonly string[],
  limitMs: number,
  environment: Record<string, string | undefined> = process.env,
): Promise<ProcessResult> {
  const start = performance.now();
  const child = Bun.spawn([...args], { env: environment, stdout: 'pipe', stderr: 'pipe' });
  const stdoutPromise = new Response(child.stdout).text();
  const stderrPromise = new Response(child.stderr).text();
  let timedOut = false;
  let forceTimer: ReturnType<typeof setTimeout> | undefined;
  const limitTimer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    forceTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, KILL_GRACE_MS);
  }, limitMs);
  const exitCode = await child.exited;
  const wallSeconds = (performance.now() - start) / MILLISECONDS_PER_SECOND;
  clearTimeout(limitTimer);
  if (forceTimer !== undefined) clearTimeout(forceTimer);
  const [stdout, stderr] = await Promise.all([stdoutPromise, stderrPromise]);
  return {
    exitCode,
    signaled: child.signalCode !== null,
    stdout,
    stderr,
    timedOut,
    wallSeconds,
  };
}

export async function runPool<T>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  let failure: unknown;
  async function worker(): Promise<void> {
    while (!failed) {
      const position = next;
      next += 1;
      if (position >= items.length) return;
      const item = items[position];
      if (item === undefined) return;
      try {
        await task(item);
      } catch (error) {
        failed = true;
        failure = error;
        return;
      }
    }
  }
  const workers: Promise<void>[] = [];
  for (let index = 0; index < Math.min(concurrency, items.length); index += 1) {
    workers.push(worker());
  }
  await Promise.all(workers);
  if (failed) throw failure;
}
