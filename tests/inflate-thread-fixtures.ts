import { resolveObjectURL } from 'node:buffer';

const RealWorker = globalThis.Worker;

export type FakeThread = {
  terminated: number;
  shared: SharedArrayBuffer | undefined;
  readonly closed: Promise<void>;
};

type Fake = {
  readonly rewrite: (url: string | URL) => string | URL;
  readonly survivesTermination?: boolean;
};

const STALL_MILLISECONDS = 6_000;

function sleep(milliseconds: number): string {
  return `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${milliseconds});`;
}

function scriptUrl(parts: (string | Blob)[]): string {
  return URL.createObjectURL(new Blob(parts, { type: 'text/javascript' }));
}

function prefixed(preamble: string): Fake['rewrite'] {
  return (url) => {
    const script = resolveObjectURL(String(url));
    if (script === undefined) throw new Error('El hilo no tiene código que ampliar');
    return scriptUrl([preamble, '\n', script]);
  };
}

export function restoreThreads(): void {
  globalThis.Worker = RealWorker;
}

export function neverStartingThreads(): FakeThread[] {
  const silent = scriptUrl(['']);
  return watchThreads({ rewrite: () => silent });
}

export function lateStartingThreads(delayMilliseconds: number): FakeThread[] {
  return watchThreads({ rewrite: prefixed(sleep(delayMilliseconds)) });
}

export function unstoppableLateThreads(delayMilliseconds: number): FakeThread[] {
  return watchThreads({ rewrite: prefixed(sleep(delayMilliseconds)), survivesTermination: true });
}

export function stallingThreads(publishedChunks: number): FakeThread[] {
  const preamble = `const load = process.getBuiltinModule.bind(process);
process.getBuiltinModule = (name) => {
  const module = load(name);
  if (name !== 'node:zlib') return module;
  let published = 0;
  const createInflate = (options) => {
    const inflate = module.createInflate(options);
    const on = inflate.on.bind(inflate);
    inflate.on = (event, listener) =>
      on(event, event !== 'data' ? listener : (chunk) => {
        if (published === ${publishedChunks}) { ${sleep(STALL_MILLISECONDS)} }
        published += 1;
        listener(chunk);
      });
    return inflate;
  };
  return { constants: module.constants, createInflate };
};`;
  return watchThreads({ rewrite: prefixed(preamble) });
}

function watchThreads({ rewrite, survivesTermination = false }: Fake): FakeThread[] {
  const threads: FakeThread[] = [];
  globalThis.Worker = class extends RealWorker {
    private readonly watched: FakeThread;

    constructor(url: string | URL) {
      super(rewrite(url));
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
      if (!survivesTermination) super.terminate();
    }
  };
  return threads;
}
