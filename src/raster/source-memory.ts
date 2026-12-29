import { createPixelMemory, type PixelMemory, SURFACE_ADDRESS } from './pixel-module.ts';

const MAX_IDLE_BYTES = 16 * 1024 * 1024;

let idle: PixelMemory | undefined;

export function withSourceMemory(bytes: number, use: (target: PixelMemory) => void): void {
  const target = takeMemory(bytes);
  try {
    use(target);
  } finally {
    if (target.memory.buffer.byteLength <= MAX_IDLE_BYTES) idle = target;
  }
}

function takeMemory(bytes: number): PixelMemory {
  const kept = idle;
  idle = undefined;
  if (kept !== undefined && kept.memory.buffer.byteLength >= SURFACE_ADDRESS + bytes) return kept;
  return createPixelMemory(bytes);
}
