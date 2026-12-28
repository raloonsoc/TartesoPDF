import { FilterError } from './filter-error.ts';
import { createInflateChunks, type InflateChunks } from './inflate-chunks.ts';
import type { ByteSource } from './predictor-rows.ts';

const INPUT_BYTES = 256 * 1024;
const CHUNK_BYTES = 256 * 1024;
const SLOT_BYTES = 256 * 1024;
const SLOTS = 16;
const WAIT_SLICE_MILLISECONDS = 50;
const MAX_SILENCE_MILLISECONDS = 2_000;

const EVENTS = 0;
const PRODUCED = 1;
const CONSUMED = 2;
const INPUT_WANTED = 3;
const INPUT_LENGTH = 4;
const FINISHED = 5;
const STOPPED = 6;
const FAILED = 7;
const DAMAGED = 8;
const FIRST_SLOT_LENGTH = 9;
const CONTROL_BYTES = (FIRST_SLOT_LENGTH + SLOTS) * Int32Array.BYTES_PER_ELEMENT;

const PROTOCOL = {
  controlBytes: CONTROL_BYTES,
  inputBytes: INPUT_BYTES,
  chunkBytes: CHUNK_BYTES,
  slotBytes: SLOT_BYTES,
  slots: SLOTS,
  events: EVENTS,
  produced: PRODUCED,
  consumed: CONSUMED,
  inputWanted: INPUT_WANTED,
  inputLength: INPUT_LENGTH,
  finished: FINISHED,
  stopped: STOPPED,
  failed: FAILED,
  damaged: DAMAGED,
  firstSlotLength: FIRST_SLOT_LENGTH,
};

function inflateWorker(protocol: typeof PROTOCOL): void {
  const { parentPort } = process.getBuiltinModule('node:worker_threads');
  parentPort?.once('message', (shared: SharedArrayBuffer) => {
    const control = new Int32Array(shared, 0, protocol.controlBytes / 4);
    const input = new Uint8Array(shared, protocol.controlBytes, protocol.inputBytes);
    const slots = new Uint8Array(shared, protocol.controlBytes + protocol.inputBytes);
    const announce = () => {
      Atomics.add(control, protocol.events, 1);
      Atomics.notify(control, protocol.events);
    };
    const stopped = () => Atomics.load(control, protocol.stopped) === 1;
    const publish = (part: Uint8Array) => {
      const produced = Atomics.load(control, protocol.produced);
      for (;;) {
        const consumed = Atomics.load(control, protocol.consumed);
        if (stopped()) return;
        if (produced - consumed < protocol.slots) break;
        Atomics.wait(control, protocol.consumed, consumed);
      }
      const slot = produced % protocol.slots;
      slots.set(part, slot * protocol.slotBytes);
      control[protocol.firstSlotLength + slot] = part.length;
      Atomics.store(control, protocol.produced, produced + 1);
      announce();
    };
    const finish = () => {
      Atomics.store(control, protocol.finished, 1);
      announce();
    };
    const guarded =
      <Arguments extends unknown[]>(task: (...values: Arguments) => void) =>
      (...values: Arguments) => {
        try {
          task(...values);
        } catch {
          Atomics.store(control, protocol.failed, 1);
          announce();
        }
      };
    const start = guarded(() => {
      if (stopped()) return;
      const zlib = process.getBuiltinModule('node:zlib');
      const inflate = zlib.createInflate({
        finishFlush: zlib.constants.Z_SYNC_FLUSH,
        chunkSize: protocol.chunkBytes,
      });
      const feed: () => void = guarded(() => {
        Atomics.store(control, protocol.inputWanted, 1);
        announce();
        if (!stopped()) Atomics.wait(control, protocol.inputWanted, 1);
        if (stopped()) return;
        const length = control[protocol.inputLength] ?? 0;
        if (length === 0) inflate.end();
        else inflate.write(input.slice(0, length), feed);
      });
      inflate.on(
        'data',
        guarded((chunk: Uint8Array) => {
          for (let first = 0; first < chunk.length; first += protocol.slotBytes) {
            publish(chunk.subarray(first, first + protocol.slotBytes));
          }
        }),
      );
      inflate.on('end', finish);
      inflate.on('error', () => {
        Atomics.store(control, protocol.damaged, 1);
        finish();
      });
      feed();
    });
    start();
  });
}

export type InflateStream = ByteSource & {
  damaged(): boolean;
  close(): void;
};

let workerUrl: string | undefined;

function inflateWorkerUrl(): string {
  const source = `(${inflateWorker.toString()})(${JSON.stringify(PROTOCOL)})`;
  workerUrl ??= URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
  return workerUrl;
}

function startWorker(): Worker {
  try {
    const worker = new Worker(inflateWorkerUrl());
    worker.unref();
    return worker;
  } catch (error) {
    throw new FilterError('No se pudo crear el hilo de descompresión', { cause: error });
  }
}

export type CompressedInput = {
  read(target: Uint8Array): number;
  whole(): Uint8Array;
};

function bytesInput(data: Uint8Array): CompressedInput {
  let position = 0;
  return {
    read(target) {
      const length = Math.min(target.length, data.length - position);
      target.set(data.subarray(position, position + length));
      position += length;
      return length;
    },
    whole: () => data,
  };
}

export function openInflateStream(
  data: Uint8Array | CompressedInput,
  pace: () => void,
): InflateStream {
  const compressed = data instanceof Uint8Array ? bytesInput(data) : data;
  const worker = startWorker();
  const shared = new SharedArrayBuffer(CONTROL_BYTES + INPUT_BYTES + SLOTS * SLOT_BYTES);
  const control = new Int32Array(shared, 0, CONTROL_BYTES / Int32Array.BYTES_PER_ELEMENT);
  const input = new Uint8Array(shared, CONTROL_BYTES, INPUT_BYTES);
  const slots = new Uint8Array(shared, CONTROL_BYTES + INPUT_BYTES);
  worker.addEventListener('error', (event) => {
    event.preventDefault();
    Atomics.store(control, FAILED, 1);
  });
  worker.postMessage(shared);

  let consumed = 0;
  let current: Uint8Array | undefined;
  let offset = 0;
  let closed = false;
  let silent = false;
  let delivered = 0;
  let fallback: InflateChunks | undefined;

  const serveInput = () => {
    if (Atomics.load(control, INPUT_WANTED) === 0) return;
    control[INPUT_LENGTH] = compressed.read(input);
    Atomics.store(control, INPUT_WANTED, 0);
    Atomics.notify(control, INPUT_WANTED);
  };

  const release = () => {
    current = undefined;
    consumed += 1;
    Atomics.store(control, CONSUMED, consumed);
    Atomics.notify(control, CONSUMED);
  };

  const stop = () => {
    if (closed) return;
    closed = true;
    Atomics.store(control, STOPPED, 1);
    Atomics.add(control, CONSUMED, 1);
    Atomics.notify(control, CONSUMED);
    Atomics.store(control, INPUT_WANTED, 0);
    Atomics.notify(control, INPUT_WANTED);
    worker.terminate();
  };

  const takeOver = (): InflateChunks => {
    stop();
    const source = createInflateChunks(compressed.whole(), pace);
    const repeated = new Uint8Array(Math.min(SLOT_BYTES, delivered));
    for (let left = delivered; left > 0; ) {
      pace();
      const length = source.read(repeated.subarray(0, left));
      if (length === 0) break;
      left -= length;
    }
    return source;
  };

  const takeSlot = (): Uint8Array | undefined => {
    let lastSign = performance.now();
    for (;;) {
      const events = Atomics.load(control, EVENTS);
      serveInput();
      if (Atomics.load(control, FAILED) === 1) {
        throw new FilterError('El hilo de descompresión ha fallado');
      }
      const finished = Atomics.load(control, FINISHED) === 1;
      if (Atomics.load(control, PRODUCED) > consumed) {
        const slot = consumed % SLOTS;
        const start = slot * SLOT_BYTES;
        return slots.subarray(start, start + (control[FIRST_SLOT_LENGTH + slot] ?? 0));
      }
      if (finished) return undefined;
      pace();
      if (Atomics.wait(control, EVENTS, events, WAIT_SLICE_MILLISECONDS) !== 'timed-out') {
        lastSign = performance.now();
        continue;
      }
      const quiet = Atomics.load(control, EVENTS) === events;
      if (quiet && performance.now() - lastSign >= MAX_SILENCE_MILLISECONDS) {
        silent = true;
        return undefined;
      }
    }
  };

  const readSlots = (target: Uint8Array): number => {
    let written = 0;
    while (written < target.length) {
      if (current === undefined) {
        current = takeSlot();
        offset = 0;
        if (current === undefined) break;
      }
      const length = Math.min(target.length - written, current.length - offset);
      target.set(current.subarray(offset, offset + length), written);
      offset += length;
      written += length;
      delivered += length;
      if (offset === current.length) release();
    }
    return written;
  };

  return {
    read(target: Uint8Array): number {
      if (fallback !== undefined) return fallback.read(target);
      const written = readSlots(target);
      if (!silent) return written;
      fallback = takeOver();
      return written + fallback.read(target.subarray(written));
    },
    damaged: () => fallback?.damaged() ?? Atomics.load(control, DAMAGED) === 1,
    close: stop,
  };
}
