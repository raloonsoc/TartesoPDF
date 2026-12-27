import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

export async function withProfilingDirectory<T>(
  root: string,
  task: (directory: string) => Promise<T>,
): Promise<T> {
  const parent = join(root, 'dist');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(join(parent, 'perfil-'));
  try {
    return await task(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
