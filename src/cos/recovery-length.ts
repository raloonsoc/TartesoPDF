import {
  asReference,
  collectIndirectNumberCandidates,
  type IndirectNumberCandidate,
} from './object-scan.ts';
import type { PdfReference, PdfStream } from './objects.ts';
import { PdfError } from './pdf-error.ts';
import { locateExactStreamData } from './stream-data.ts';

export type NumericValue = {
  generation: number;
  value: number;
};

export type LengthLookup = {
  readonly numericValues: ReadonlyMap<number, NumericValue>;
  indirectNumbers: ReadonlyMap<string, readonly IndirectNumberCandidate[]> | undefined;
};

export function resolveStreamLength(
  bytes: Uint8Array,
  stream: PdfStream,
  lengths: LengthLookup,
): number | undefined {
  const rawLength = stream.dictionary.entries.get('Length');
  if (typeof rawLength === 'number') return rawLength;
  const reference = asReference(rawLength);
  if (reference === undefined) return undefined;
  return resolveIndirectLength(bytes, stream, reference, lengths);
}

function resolveIndirectLength(
  bytes: Uint8Array,
  stream: PdfStream,
  reference: PdfReference,
  lengths: LengthLookup,
): number {
  const known = lengths.numericValues.get(reference.objectNumber);
  if (
    known !== undefined &&
    known.generation === reference.generation &&
    locateExactStreamData(bytes, stream, known.value, bytes.length) !== undefined
  ) {
    return known.value;
  }
  const key = `${reference.objectNumber} ${reference.generation}`;
  lengths.indirectNumbers ??= collectIndirectNumberCandidates(bytes);
  const candidates = lengths.indirectNumbers.get(key) ?? [];
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const candidate = candidates[index];
    if (candidate === undefined) continue;
    const exact = locateExactStreamData(bytes, stream, candidate.value, bytes.length);
    if (exact === undefined) continue;
    if (
      candidate.offset > stream.dataStart &&
      candidate.offset < stream.dataStart + candidate.value
    ) {
      continue;
    }
    if (candidate.offset >= stream.dataStart && candidate.offset < exact.objectEnd) continue;
    return candidate.value;
  }
  throw new PdfError(
    'La reconstrucción de la xref es ambigua: /Length indirecto sin candidato válido',
  );
}
