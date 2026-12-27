import {
  type DocumentEncryption,
  type OpenedEncryption,
  openDocumentEncryption,
} from './encryption.ts';
import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import { type ObjectStream, readCompressedObject, readObjectStream } from './object-stream.ts';
import type { PdfDictionary, PdfObject, PdfStream } from './objects.ts';
import { PdfError, PdfOffsetError, PdfUnrecoverableError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES, readStreamData } from './stream-data.ts';
import { type DecodedImageStream, decodeStream, decodeStreamForImage } from './stream-decoder.ts';
import { readXref } from './xref.ts';
import { rebuildXref } from './xref-recovery.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_RESOLUTION_DEPTH = 32;
const MAX_OBJECT_STREAM_BYTES = 512 * 1024 * 1024;

type CachedObjectStream =
  { kind: 'decoded'; stream: ObjectStream } | { kind: 'error'; error: PdfError };

type StreamContext = {
  readonly objectNumber: number;
  readonly generation: number;
  readonly decrypt: boolean;
};

type ImageStream =
  | Exclude<DecodedImageStream, { readonly kind: 'jbig2' }>
  | {
      readonly kind: 'jbig2';
      readonly data: Uint8Array;
      readonly globals: Uint8Array | undefined;
    };

export class CosDocument {
  private readonly objects = new Map<number, PdfObject>();
  private readonly loading = new Set<number>();
  private readonly streamBytes = new WeakMap<PdfStream, Uint8Array>();
  private readonly rawStreamBytes = new WeakMap<PdfStream, Uint8Array>();
  private readonly streamContexts = new WeakMap<PdfStream, StreamContext>();
  private readonly objectStreams = new Map<number, CachedObjectStream>();
  private sortedObjectOffsets: readonly number[] | undefined = undefined;
  private remainingObjectStreamBytes = MAX_OBJECT_STREAM_BYTES;
  private readonly encryption: DocumentEncryption | undefined;
  private readonly encryptedObjectNumber: number | undefined;

  private constructor(
    private readonly bytes: Uint8Array,
    private readonly entries: ReadonlyMap<number, XrefEntry>,
    readonly trailer: PdfDictionary,
    encryption: OpenedEncryption | undefined,
  ) {
    this.encryption = encryption?.handler;
    this.encryptedObjectNumber = encryption?.encryptObjectNumber;
  }

  static open(bytes: Uint8Array): CosDocument {
    let entries: ReadonlyMap<number, XrefEntry>;
    let trailer: PdfDictionary;
    try {
      const xref = readXref(bytes);
      entries = xref.entries;
      trailer = xref.trailer;
    } catch (error) {
      if (!(error instanceof PdfError) || error instanceof PdfUnrecoverableError) throw error;
      const rebuilt = CosDocument.openRebuilt(bytes);
      if (rebuilt === undefined) throw error;
      return rebuilt;
    }
    const encryption = openDocumentEncryption(bytes, entries, trailer);
    return new CosDocument(bytes, entries, trailer, encryption);
  }

  static openRebuilt(bytes: Uint8Array): CosDocument | undefined {
    const rebuilt = rebuildXref(bytes);
    if (rebuilt === undefined) return undefined;
    return new CosDocument(bytes, rebuilt.entries, rebuilt.trailer, undefined);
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

  readStream(stream: PdfStream, maxBytes = MAX_DECODED_STREAM_BYTES): Uint8Array {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
      throw new PdfError('Límite de stream inválido');
    const data = this.readEncodedStream(stream);
    return decodeStream(
      data,
      stream.dictionary,
      (object) => this.resolve(object),
      Math.min(maxBytes, MAX_DECODED_STREAM_BYTES),
      this.encryption !== undefined,
    );
  }

  createInlineStream(dictionary: PdfDictionary, data: Uint8Array): PdfStream {
    const stream: PdfStream = { kind: 'stream', dictionary, dataStart: 0 };
    this.streamBytes.set(stream, data);
    return stream;
  }

  readImageStream(stream: PdfStream): ImageStream {
    const data = this.readEncodedStream(stream);
    const decoded = decodeStreamForImage(
      data,
      stream.dictionary,
      (object) => this.resolve(object),
      MAX_DECODED_STREAM_BYTES,
      this.encryption !== undefined,
    );
    if (decoded.kind !== 'jbig2') return decoded;
    return { ...decoded, globals: this.readGlobals(decoded.globals) };
  }

  private readGlobals(reference: PdfObject): Uint8Array | undefined {
    const value = this.resolve(reference);
    if (value === null) return undefined;
    if (typeof value !== 'object' || value.kind !== 'stream') {
      throw new PdfError('/JBIG2Globals no es un stream');
    }
    return this.readStream(value);
  }

  private readRawStream(stream: PdfStream): Uint8Array {
    const cached = this.rawStreamBytes.get(stream);
    if (cached !== undefined) return cached;
    const length = this.resolve(stream.dictionary.entries.get('Length') ?? null);
    const data = readStreamData(
      this.bytes,
      stream,
      length,
      this.streamSearchLimit(stream.dataStart),
    );
    this.rawStreamBytes.set(stream, data);
    return data;
  }

  private readEncodedStream(stream: PdfStream): Uint8Array {
    const cached = this.streamBytes.get(stream);
    if (cached !== undefined) return cached;
    let data = this.readRawStream(stream);
    const context = this.streamContexts.get(stream);
    if (
      context?.decrypt === true &&
      this.encryption !== undefined &&
      this.encryptedObjectNumber !== context.objectNumber
    ) {
      data = this.encryption.decryptStream(
        stream.dictionary,
        data,
        context.objectNumber,
        context.generation,
        (object) => this.resolve(object),
      );
    }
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
    const bytes = decodeStream(
      data,
      dictionary,
      (object) => this.resolve(object),
      limit,
      this.encryption !== undefined,
    );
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
    const excluded = number === this.encryptedObjectNumber || isXrefStream(value);
    const encryption = this.encryption;
    const result =
      !excluded && encryption !== undefined
        ? decryptObjectStrings(value, (bytes) =>
            encryption.decryptString(bytes, number, generation),
          )
        : value;
    if (isStreamObject(result)) {
      this.streamContexts.set(result, {
        objectNumber: number,
        generation,
        decrypt: !excluded && encryption !== undefined,
      });
      this.readRawStream(result);
    }
    return result;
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

function isStreamObject(value: PdfObject): value is PdfStream {
  return typeof value === 'object' && value !== null && value.kind === 'stream';
}

function isXrefStream(value: PdfObject): boolean {
  if (!isStreamObject(value)) return false;
  const type = value.dictionary.entries.get('Type');
  return typeof type === 'object' && type !== null && type.kind === 'name' && type.value === 'XRef';
}

function decryptObjectStrings(
  value: PdfObject,
  decrypt: (bytes: Uint8Array) => Uint8Array,
): PdfObject {
  if (value === null || typeof value !== 'object') return value;
  switch (value.kind) {
    case 'string':
      return { kind: 'string', bytes: decrypt(value.bytes) };
    case 'array': {
      const items: PdfObject[] = [];
      for (const item of value.items) items.push(decryptObjectStrings(item, decrypt));
      return { kind: 'array', items };
    }
    case 'dictionary':
      return decryptDictionary(value, decrypt);
    case 'stream':
      return {
        kind: 'stream',
        dictionary: decryptDictionary(value.dictionary, decrypt),
        dataStart: value.dataStart,
      };
    default:
      return value;
  }
}

function decryptDictionary(
  dictionary: PdfDictionary,
  decrypt: (bytes: Uint8Array) => Uint8Array,
): PdfDictionary {
  const entries = new Map<string, PdfObject>();
  for (const [key, item] of dictionary.entries) {
    entries.set(key, decryptObjectStrings(item, decrypt));
  }
  return { kind: 'dictionary', entries };
}
