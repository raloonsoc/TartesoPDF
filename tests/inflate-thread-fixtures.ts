const RealWorker = globalThis.Worker;

export type FakeThread = {
  terminated: number;
  shared: SharedArrayBuffer | undefined;
  readonly closed: Promise<void>;
};

const STALL_MILLISECONDS = 6_000;

const STALL = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${STALL_MILLISECONDS});`;

function scriptUrl(source: string): string {
  return URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
}

export function restoreThreads(): void {
  globalThis.Worker = RealWorker;
}

export function neverStartingThreads(): FakeThread[] {
  return watchThreads(scriptUrl(''), {});
}

export function lateStartingThreads(delayMilliseconds: number): FakeThread[] {
  const delay = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${delayMilliseconds});`;
  return watchThreads(undefined, { preload: scriptUrl(delay) });
}

export function stallingThreads(deliveredChunks: number): FakeThread[] {
  const prelude = `const load = process.getBuiltinModule.bind(process);
process.getBuiltinModule = (name) => {
  const module = load(name);
  if (name !== 'node:zlib') return module;
  let delivered = 0;
  const createInflate = (options) => {
    const inflate = module.createInflate(options);
    const on = inflate.on.bind(inflate);
    inflate.on = (event, listener) =>
      on(event, event !== 'data' ? listener : (chunk) => {
        if (delivered === ${deliveredChunks}) { ${STALL} }
        delivered += 1;
        listener(chunk);
      });
    return inflate;
  };
  return { constants: module.constants, createInflate };
};`;
  return watchThreads(undefined, { preload: scriptUrl(prelude) });
}

function watchThreads(replacement: string | undefined, options: WorkerOptions): FakeThread[] {
  const threads: FakeThread[] = [];
  globalThis.Worker = class extends RealWorker {
    private readonly watched: FakeThread;

    constructor(url: string | URL) {
      super(replacement ?? url, options);
      const closed = new Promise<void>((resolve) => {
        this.addEventListener('close', () => resolve());
      });
      this.watched = { terminated: 0, shared: undefined, closed };
      threads.push(this.watched);
    }

    override postMessage(message: unknown): void {
      if (message instanceof SharedArrayBuffer) this.watched.shared = message;
      super.postMessage(message);
    }

    override terminate(): void {
      this.watched.terminated += 1;
      super.terminate();
    }
  };
  return threads;
}
