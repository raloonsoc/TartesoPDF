export type ColdOptions = {
  readonly runs: number;
  readonly profileRuns: number;
  readonly longSide: number;
  readonly extraFiles: readonly string[];
};

export class ColdError extends Error {
  override readonly name = 'ColdError';
}

const USAGE = 'uso: just frio [--pasadas N] [--perfiles N] [--lado PX] [FICHERO.pdf...]';
const DEFAULT_RUNS = 21;
const DEFAULT_PROFILE_RUNS = 5;
const DEFAULT_LONG_SIDE = 1000;
const POSITIVE_INTEGER = /^[1-9]\d{0,5}$/;
const OPTION_PREFIX = '--';

const NUMBER_OPTIONS = {
  '--pasadas': 'runs',
  '--perfiles': 'profileRuns',
  '--lado': 'longSide',
} as const;

function isNumberOption(text: string): text is keyof typeof NUMBER_OPTIONS {
  return Object.hasOwn(NUMBER_OPTIONS, text);
}

export function parseColdArguments(args: readonly string[]): ColdOptions {
  const numbers = {
    runs: DEFAULT_RUNS,
    profileRuns: DEFAULT_PROFILE_RUNS,
    longSide: DEFAULT_LONG_SIDE,
  };
  const extraFiles: string[] = [];
  const pending = args[Symbol.iterator]();
  for (const argument of pending) {
    if (isNumberOption(argument)) {
      const value: string | undefined = pending.next().value;
      if (value === undefined || !POSITIVE_INTEGER.test(value)) {
        throw new ColdError(`${argument} necesita un entero positivo`);
      }
      numbers[NUMBER_OPTIONS[argument]] = Number(value);
    } else if (argument.startsWith(OPTION_PREFIX)) {
      throw new ColdError(USAGE);
    } else {
      extraFiles.push(argument);
    }
  }
  return { ...numbers, extraFiles };
}
