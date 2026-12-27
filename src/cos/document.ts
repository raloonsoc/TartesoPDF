import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import { type ObjectStream, readCompressedObject, readObjectStream } from './object-stream.ts';
import type { PdfDictionary, PdfObject, PdfStream } from './objects.ts';
import { PdfError, PdfOffsetError, PdfUnrecoverableError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES, readStreamData } from './stream-data.ts';
import { decodeStream } from './stream-decoder.ts';
import { readXref } from './xref.ts';
import { rebuildXref } from './xref-recovery.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_RESOLUTION_DEPTH = 32;
const MAX_OBJECT_STREAM_BYTES = 512 * 1024 * 1024;

type CachedObjectStream =
  { kind: 'decoded'; stream: ObjectStream } | { kind: 'error'; error: PdfError };

export class CosDocument {
  private readonly objects = new Map<number, PdfObject>();
  private readonly loading = new Set<number>();
  private readonly streamBytes = new WeakMap<PdfStream, Uint8Array>();
  private readonly objectStreams = new Map<number, CachedObjectStream>();
  private sortedObjectOffsets: readonly number[] | undefined = undefined;
  private remainingObjectStreamBytes = MAX_OBJECT_STREAM_BYTES;

  private constructor(
    private readonly bytes: Uint8Array,
    private readonly entries: ReadonlyMap<number, XrefEntry>,
    readonly trailer: PdfDictionary,
  ) {}

  static open(bytes: Uint8Array): CosDocument {
    try {
      const { entries, trailer } = readXref(bytes);
      return new CosDocument(bytes, entries, trailer);
    } catch (error) {
      if (!(error instanceof PdfError) || error instanceof PdfUnrecoverableError) throw error;
      const rebuilt = CosDocument.openRebuilt(bytes);
      if (rebuilt === undefined) throw error;
      return rebuilt;
    }
  }

  static openRebuilt(bytes: Uint8Array): CosDocument | undefined {
    const rebuilt = rebuildXref(bytes);
    if (rebuilt === undefined) return undefined;
    return new CosDocument(bytes, rebuilt.entries, rebuilt.trailer);
  }

  resolve(object: PdfObject): PdfObject {
    if (object === null || typeof object !== 'object' || object.kind !== 'reference') return object;

    const { objectNumber, generation } = object;
    const entry = this.entries.get(objectNumber);
    if (entry === undefined || entry.kind === 'free') return null;
    if (generation !== (entry.kind === 'offset' ? entry.generation : 0)) return null;

    return this.whileLoading(objectNumber, () => {
      let value = this.objects.get(objectNumber);
      if (value === undefined) {
        value =
          entry.kind === 'offset'
            ? this.readIndirectObject(objectNumber, entry)
            : readCompressedObject(this.loadObjectStream(entry.streamNumber), objectNumber);
        this.objects.set(objectNumber, value);
      }
      return this.resolve(value);
    });
  }

  readStream(stream: PdfStream): Uint8Array {
    const data = this.readEncodedStream(stream);
    return decodeStream(
      data,
      stream.dictionary,
      (object) => this.resolve(object),
      MAX_DECODED_STREAM_BYTES,
    );
  }

  private readEncodedStream(stream: PdfStream): Uint8Array {
    const cached = this.streamBytes.get(stream);
    if (cached !== undefined) return cached;
    const length = this.resolve(stream.dictionary.entries.get('Length') ?? null);
    const data = readStreamData(
      this.bytes,
      stream,
      length,
      this.streamSearchLimit(stream.dataStart),
    );
    this.streamBytes.set(stream, data);
    return data;
  }

  private streamSearchLimit(dataStart: number): number {
    const offsets = this.objectOffsets();
    let low = 0;
    let high = offsets.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      const offset = offsets[middle] ?? this.bytes.length;
      if (offset > dataStart) high = middle;
      else low = middle + 1;
    }
    return offsets[low] ?? this.bytes.length;
  }

  private objectOffsets(): readonly number[] {
    if (this.sortedObjectOffsets !== undefined) return this.sortedObjectOffsets;
    const offsets: number[] = [];
    for (const entry of this.entries.values()) {
      if (entry.kind === 'offset') offsets.push(entry.offset);
    }
    offsets.sort((left, right) => left - right);
    this.sortedObjectOffsets = offsets;
    return offsets;
  }

  private loadObjectStream(number: number): ObjectStream {
    const cached = this.objectStreams.get(number);
    if (cached?.kind === 'decoded') return cached.stream;
    if (cached?.kind === 'error') throw cached.error;

    return this.whileLoading(number, () => {
      try {
        const stream = this.decodeObjectStream(number);
        this.objectStreams.set(number, { kind: 'decoded', stream });
        return stream;
      } catch (error) {
        if (error instanceof PdfError) this.objectStreams.set(number, { kind: 'error', error });
        throw error;
      }
    });
  }

  private decodeObjectStream(number: number): ObjectStream {
    const entry = this.entries.get(number);
    if (entry?.kind !== 'offset' || entry.generation !== 0) {
      throw new PdfError(`Entrada xref inválida para el stream de objetos ${number}`);
    }
    const value = this.objects.get(number) ?? this.readIndirectObject(number, entry);
    if (typeof value !== 'object' || value?.kind !== 'stream') {
      throw new PdfError(`Se esperaba un stream de objetos en el objeto ${number}`);
    }
    const { dictionary } = value;
    const type = this.resolve(dictionary.entries.get('Type') ?? null);
    if (typeof type !== 'object' || type?.kind !== 'name' || type.value !== 'ObjStm') {
      throw new PdfError(`Se esperaba /Type /ObjStm en el objeto ${number}`);
    }
    const count = this.resolve(dictionary.entries.get('N') ?? null);
    const first = this.resolve(dictionary.entries.get('First') ?? null);
    const data = this.readEncodedStream(value);
    const limit = Math.min(MAX_DECODED_STREAM_BYTES, this.remainingObjectStreamBytes);
    const bytes = decodeStream(data, dictionary, (object) => this.resolve(object), limit);
    if (bytes.length > this.remainingObjectStreamBytes) {
      throw new PdfError('Presupuesto de bytes de streams de objetos superado');
    }
    const stream = readObjectStream(bytes, count, first);
    this.remainingObjectStreamBytes -= bytes.length;
    this.objects.set(number, value);
    return stream;
  }

  private readIndirectObject(
    number: number,
    entry: Extract<XrefEntry, { kind: 'offset' }>,
  ): PdfObject {
    const { offset, generation } = entry;
    if (offset >= this.bytes.length) {
      throw new PdfOffsetError('Objeto indirecto fuera del fichero', offset);
    }
    const lexer = new Lexer(this.bytes, offset);
    const object = new ObjectParser(lexer).parseIndirectObject('at-offset');
    if (object.objectNumber !== number || object.generation !== generation) {
      throw new PdfOffsetError(
        `El objeto indirecto no coincide con la entrada xref de ${number}`,
        offset,
      );
    }
    const { value } = object;
    if (typeof value === 'object' && value?.kind === 'stream') this.readEncodedStream(value);
    return value;
  }

  private whileLoading<T>(number: number, read: () => T): T {
    if (this.loading.has(number)) throw new PdfError(`Ciclo al resolver el objeto ${number}`);
    if (this.loading.size >= MAX_RESOLUTION_DEPTH) {
      throw new PdfError('Profundidad máxima de resolución de objetos superada');
    }
    this.loading.add(number);
    try {
      return read();
    } finally {
      this.loading.delete(number);
    }
  }
}
