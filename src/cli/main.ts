import { writeSync } from 'node:fs';
import manifest from '../../package.json';
import { parseArguments, UsageError } from './arguments.ts';
import { type ArenaEvent, serializeEvent } from './protocol.ts';

const ENGINE_NAME = 'TartesoPDF';
const STDOUT = 1;
const STDERR = 2;
const EXIT_FAILURE = 1;
const EXIT_USAGE = 2;

function emit(event: ArenaEvent): void {
  writeSync(STDOUT, serializeEvent(event));
}

function main(args: readonly string[]): number {
  try {
    parseArguments(args);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    writeSync(STDERR, `${error.message}\n`);
    return EXIT_USAGE;
  }
  emit({ paso: 'motor', nombre: ENGINE_NAME, version: manifest.version });
  emit({ paso: 'abrir', error: 'todavía no se pueden abrir documentos' });
  return EXIT_FAILURE;
}

process.exitCode = main(Bun.argv.slice(2));
