import {
  createOpenDeadline,
  MAX_DOCUMENT_RETAINED_BYTES,
  type OpenLimits,
  type PageBudget,
} from './budget.ts';
import {
  type DocumentEncryption,
  type OpenedEncryption,
  openDocumentEncryption,
} from './encryption.ts';
import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import { type ObjectStream, readCompressedObject, readObjectStream } from './object-stream.ts';
import type { PdfDictionary, PdfObject, PdfStream } from './objects.ts';
import {
  PdfError,
  PdfOffsetError,
  PdfStreamLimitError,
  PdfUnrecoverableError,
} from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES, readStreamData } from './stream-data.ts';
import { type DecodedImageStream, decodeStream, decodeStreamForImage } from './stream-decoder.ts';
import { readXref } from './xref.ts';
import { rebuildXref } from './xref-recovery.ts';
import type { XrefEntry } from './xref-section.ts';

const MAX_RESOLUTION_DEPTH = 32;

type CachedObjectStream =
  { kind: 'decoded'; stream: ObjectStream } | { kind: 'error'; error: PdfError };

export type DocumentLimits = OpenLimits & {
  readonly maxRetainedBytes?: number;
};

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
  private remainingRetainedBytes: number;
  private remainingDecryptedBytes: number;
  private pageBudget: PageBudget | undefined = undefined;
  private readonly encryption: DocumentEncryption | undefined;
  private readonly encryptedObjectNumber: number | undefined;

  private constructor(
    private readonly bytes: Uint8Array,
    private readonly entries: ReadonlyMap<number, XrefEntry>,
    readonly trailer: PdfDictionary,
    encryption: OpenedEncryption | undefined,
    limits: DocumentLimits,
    readonly checkOpenDeadline: () => void,
  ) {
    this.remainingRetainedBytes = limits.maxRetainedBytes ?? MAX_DOCUMENT_RETAINED_BYTES;
    this.remainingDecryptedBytes = this.remainingRetainedBytes + bytes.length;
    this.encryption = encryption?.handler;
    this.encryptedObjectNumber = encryption?.encryptObjectNumber;
  }

  static open(bytes: Uint8Array, limits: DocumentLimits = {}): CosDocument {
    const checkDeadline = createOpenDeadline(limits);
    let entries: ReadonlyMap<number, XrefEntry>;
    let trailer: PdfDictionary;
    try {
      const xref = readXref(bytes, checkDeadline);
      entries = xref.entries;
      trailer = xref.trailer;
    } catch (error) {
      if (!(error instanceof PdfError) || error instanceof PdfUnrecoverableError) throw error;
      const rebuilt = CosDocument.openRebuilt(bytes, limits, checkDeadline);
      if (rebuilt === undefined) throw error;
      return rebuilt;
    }
    const encryption = openDocumentEncryption(bytes, entries, trailer);
    return new CosDocument(bytes, entries, trailer, encryption, limits, checkDeadline);
  }

  static openRebuilt(
    bytes: Uint8Array,
    limits: DocumentLimits = {},
    checkDeadline = createOpenDeadline(limits),
  ): CosDocument | undefined {
    const rebuilt = rebuildXref(bytes, checkDeadline);
    if (rebuilt === undefined) return undefined;
    const { entries, trailer } = rebuilt;
    return new CosDocument(bytes, entries, trailer, undefined, limits, checkDeadline);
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

  withPageBudget<T>(budget: PageBudget, run: () => T): T {
    const previous = this.pageBudget;
    this.pageBudget = budget;
    try {
      return run();
    } finally {
      this.pageBudget = previous;
    }
  }

  chargeWork(units: number): void {
    this.pageBudget?.chargeWork(units);
  }

  readStream(stream: PdfStream, maxBytes = MAX_DECODED_STREAM_BYTES): Uint8Array {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
      throw new PdfError('Límite de stream inválido');
    const data = this.readEncodedStream(stream);
    return this.decodeForPage(Math.min(maxBytes, MAX_DECODED_STREAM_BYTES), (limit) => {
      const decoded = decodeStream(
        data,
        stream.dictionary,
        (object) => this.resolve(object),
        limit,
        this.encryption !== undefined,
        (bytes) => this.chargeDecodedStage(bytes),
      );
      return decoded;
    });
  }

  readRetainedStream(stream: PdfStream): Uint8Array {
    const limit = Math.min(MAX_DECODED_STREAM_BYTES, this.remainingRetainedBytes);
    let decoded: Uint8Array;
    try {
      decoded = this.readStream(stream, limit);
    } catch (error) {
      if (!(error instanceof PdfStreamLimitError) || limit === MAX_DECODED_STREAM_BYTES) {
        throw error;
      }
      throw new PdfError('Se agotó el presupuesto de bytes que el documento puede conservar');
    }
    this.remainingRetainedBytes -= decoded.length;
    return decoded;
  }

  createInlineStream(dictionary: PdfDictionary, data: Uint8Array): PdfStream {
    const stream: PdfStream = { kind: 'stream', dictionary, dataStart: 0 };
    this.streamBytes.set(stream, data);
    return stream;
  }

  readImageStream(stream: PdfStream): ImageStream {
    const data = this.readEncodedStream(stream);
    this.pageBudget?.checkDeadline();
    let decoded: DecodedImageStream;
    try {
      decoded = decodeStreamForImage(
        data,
        stream.dictionary,
        (object) => this.resolve(object),
        MAX_DECODED_STREAM_BYTES,
        this.encryption !== undefined,
        (bytes) => {
          this.chargeWork(bytes);
          return MAX_DECODED_STREAM_BYTES;
        },
      );
    } catch (error) {
      if (error instanceof PdfStreamLimitError) this.chargeWork(MAX_DECODED_STREAM_BYTES);
      throw error;
    }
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

  private chargeDecodedStage(bytes: number): number {
    const budget = this.pageBudget;
    if (budget === undefined) return MAX_DECODED_STREAM_BYTES;
    budget.chargeDecodedBytes(bytes);
    return budget.remainingDecodedBytes;
  }

  private decodeForPage<T>(maxBytes: number, decode: (limit: number) => T): T {
    const budget = this.pageBudget;
    if (budget === undefined) return decode(maxBytes);
    budget.checkDeadline();
    const limit = Math.min(maxBytes, budget.remainingDecodedBytes);
    try {
      return decode(limit);
    } catch (error) {
      if (!(error instanceof PdfStreamLimitError)) throw error;
      if (budget.remainingDecodedBytes < maxBytes) budget.exhaust('decoded-bytes');
      budget.chargeDecodedBytes(limit);
      throw error;
    }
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
      if (data.length > this.remainingDecryptedBytes) {
        throw new PdfError('Se agotó el presupuesto de bytes que el documento puede conservar');
      }
      this.remainingDecryptedBytes -= data.length;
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
    const limit = Math.min(MAX_DECODED_STREAM_BYTES, this.remainingRetainedBytes);
    const bytes = decodeStream(
      data,
      dictionary,
      (object) => this.resolve(object),
      limit,
      this.encryption !== undefined,
    );
    const stream = readObjectStream(bytes, count, first);
    this.remainingRetainedBytes -= bytes.length;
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
