export type RenderRequest = {
  readonly file: string;
  readonly longSidePixels: number;
  readonly outputPrefix: string;
  readonly pages: readonly number[];
};

export class UsageError extends Error {
  override readonly name = 'UsageError';
}

const POSITIVE_INTEGER = /^[1-9]\d*$/;

function parsePositiveInteger(text: string, label: string): number {
  const value = Number(text);
  if (!POSITIVE_INTEGER.test(text) || !Number.isSafeInteger(value)) {
    throw new UsageError(`${label} debe ser un entero positivo, no "${text}"`);
  }
  return value;
}

export function parseArguments(args: readonly string[]): RenderRequest {
  const [file, longSide, outputPrefix, ...pages] = args;
  if (!file || !longSide || !outputPrefix || pages.length === 0) {
    throw new UsageError('uso: tartesopdf FICHERO.pdf LADO_PX PREFIJO PÁGINA [PÁGINA...]');
  }
  return {
    file,
    longSidePixels: parsePositiveInteger(longSide, 'LADO_PX'),
    outputPrefix,
    pages: pages.map((page) => parsePositiveInteger(page, 'PÁGINA')),
  };
}
