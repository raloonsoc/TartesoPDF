import {
  createOpenDeadline,
  MAX_DOCUMENT_RETAINED_BYTES,
  type OpenLimits,
  type PageBudget,
} from './budget.ts';
import { chargeDecodedStage, decodeForPage, paceForPage } from './page-decoding.ts';
import { type DocumentSource, readDocumentSource } from './document-source.ts';
import type { DocumentEncryption } from './encryption.ts';
import { type ImageStream, withGlobals } from './jbig2-globals.ts';
import { Lexer } from './lexer.ts';
import { ObjectParser } from './object-parser.ts';
import { type ObjectStream, readCompressedObject, readObjectStream } from './object-stream.ts';
import type { PdfDictionary, PdfObject, PdfStream } from './objects.ts';
import { PdfError, PdfOffsetError, PdfRecursionError, PdfStreamLimitError } from './pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES, readStreamData } from './stream-data.ts';
import { type DecodedImageStream, decodeStream, decodeStreamForImage } from './stream-decoder.ts';
import { decryptObjectStrings } from './string-decryption.ts';
import { rebuildXref } from './xref-recovery.ts';
import type { XrefEntry, XrefLookup } from './xref-section.ts';

const MAX_RESOLUTION_DEPTH = 32;

export type StreamDamage = 'reject' | 'salvage' | 'recover';

type CachedObjectStream =
  { kind: 'decoded'; stream: ObjectStream } | { kind: 'error'; error: PdfError };

export type DocumentLimits = OpenLimits & {
  readonly maxRetainedBytes?: number;
  readonly maxDecryptedBytes?: number;
};

export type ResolvedObject = {
  readonly value: PdfObject;
  readonly objectNumber: number | undefined;
};

const MISSING_OBJECT: ResolvedObject = { value: null, objectNumber: undefined };

export type PacedStream = {
  readonly data: Uint8Array;
  readonly pace: (units: number) => void;
  readonly announce: (length: number) => void;
  readonly reportDamage: ((message: string) => void) | undefined;
};

type StreamContext = {
  readonly objectNumber: number;
  readonly generation: number;
  readonly decrypt: boolean;
};

export class CosDocument {
  private readonly objects = new Map<number, PdfObject>();
  private readonly loading = new Set<number>();
  private readonly failedObjects = new Map<number, PdfError>();
  private readonly streamBytes = new WeakMap<PdfStream, Uint8Array>();
  private readonly rawStreamBytes = new WeakMap<PdfStream, Uint8Array>();
  private readonly streamContexts = new WeakMap<PdfStream, StreamContext>();
  private readonly objectStreams = new Map<number, CachedObjectStream>();
  private sortedObjectOffsets: Float64Array | undefined = undefined;
  private remainingRetainedBytes: number;
  private readonly retainedStreams = new Map<PdfStream, Map<StreamDamage, Uint8Array>>();
  private remainingDecryptedBytes: number;
  private denied = false;
  private pageBudget: PageBudget | undefined = undefined;
  private reportDamage: ((message: string) => void) | undefined = undefined;
  private opening = true;
  private readonly encryption: DocumentEncryption | undefined;
  private readonly encryptedObjectNumber: number | undefined;

  private readonly entries: XrefLookup;
  readonly trailer: PdfDictionary;

  private constructor(
    private readonly bytes: Uint8Array,
    { entries, trailer, encryption }: DocumentSource,
    private readonly limits: DocumentLimits,
    readonly checkOpenDeadline: () => void,
  ) {
    this.entries = entries;
    this.trailer = trailer;
    this.remainingRetainedBytes = limits.maxRetainedBytes ?? MAX_DOCUMENT_RETAINED_BYTES;
    this.remainingDecryptedBytes =
      limits.maxDecryptedBytes ?? this.remainingRetainedBytes + bytes.length;
    this.encryption = encryption?.handler;
    this.encryptedObjectNumber = encryption?.encryptObjectNumber;
  }

  static open(bytes: Uint8Array, limits: DocumentLimits = {}): CosDocument {
    const checkDeadline = createOpenDeadline(limits);
    const source = readDocumentSource(bytes, checkDeadline);
    return new CosDocument(bytes, source, limits, checkDeadline);
  }

  static openRebuilt(
    bytes: Uint8Array,
    limits: DocumentLimits = {},
    checkDeadline = createOpenDeadline(limits),
  ): CosDocument | undefined {
    const rebuilt = rebuildXref(bytes, checkDeadline);
    if (rebuilt === undefined) return undefined;
    return new CosDocument(bytes, rebuilt, limits, checkDeadline);
  }

  resolve(object: PdfObject): PdfObject {
    if (object === null || typeof object !== 'object' || object.kind !== 'reference') return object;
    return this.follow(object, keepAlways).value;
  }

  follow(object: PdfObject, keeps: (objectNumber: number) => boolean): ResolvedObject {
    if (object === null || typeof object !== 'object' || object.kind !== 'reference') {
      return { value: object, objectNumber: undefined };
    }
    const { objectNumber, generation } = object;
    const entry = this.entries.get(objectNumber);
    if (entry === undefined || entry.kind === 'free') return MISSING_OBJECT;
    if (generation !== (entry.kind === 'offset' ? entry.generation : 0)) return MISSING_OBJECT;

    return this.whileLoading(objectNumber, () => {
      let value = this.objects.get(objectNumber);
      if (value === undefined) {
        value = this.loadObject(objectNumber, entry);
        if (keeps(objectNumber)) this.objects.set(objectNumber, value);
      }
      if (value === null || typeof value !== 'object' || value.kind !== 'reference') {
        return { value, objectNumber };
      }
      return this.follow(value, keeps);
    });
  }

  private loadObject(number: number, entry: Exclude<XrefEntry, { kind: 'free' }>): PdfObject {
    const failed = this.failedObjects.get(number);
    if (failed !== undefined) throw failed;
    this.pageBudget?.checkDeadline();
    try {
      return entry.kind === 'offset'
        ? this.readIndirectObject(number, entry)
        : readCompressedObject(this.loadObjectStream(entry.streamNumber), number, entry.index);
    } catch (error) {
      if (isLasting(error)) this.failedObjects.set(number, error);
      throw error;
    }
  }

  withPageBudget<T>(budget: PageBudget, run: () => T, reportDamage?: (message: string) => void): T {
    const previousBudget = this.pageBudget;
    const previousReport = this.reportDamage;
    this.pageBudget = budget;
    this.reportDamage = reportDamage;
    try {
      return run();
    } finally {
      this.pageBudget = previousBudget;
      this.reportDamage = previousReport;
    }
  }

  get retentionDenied(): boolean {
    return this.denied;
  }

  get remainingLimits(): Required<Pick<DocumentLimits, 'maxRetainedBytes' | 'maxDecryptedBytes'>> {
    return {
      maxRetainedBytes: this.remainingRetainedBytes,
      maxDecryptedBytes: this.remainingDecryptedBytes,
    };
  }

  finishOpening(): void {
    this.opening = false;
  }

  get decryptsCryptFilter(): boolean {
    return this.encryption !== undefined;
  }

  chargeWork(units: number): void {
    this.pageBudget?.chargeWork(units);
  }

  checkDeadline(): void {
    this.pageBudget?.checkDeadline();
  }

  beginFunctionWork(): void {
    this.pageBudget?.beginFunctionWork();
  }

  endFunctionWork(): void {
    this.pageBudget?.endFunctionWork();
  }

  beginCompilation(): void {
    this.pageBudget?.beginCompilation();
  }

  endCompilation(): void {
    this.pageBudget?.endCompilation();
  }

  readStream(
    stream: PdfStream,
    maxBytes = MAX_DECODED_STREAM_BYTES,
    damage: StreamDamage = 'reject',
  ): Uint8Array {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 0)
      throw new PdfError('Límite de stream inválido');
    const data = this.readEncodedStream(stream);
    const onDamage = this.onStreamDamage(damage);
    return decodeForPage(this.pageBudget, Math.min(maxBytes, MAX_DECODED_STREAM_BYTES), (limit) => {
      const decoded = decodeStream(
        data,
        stream.dictionary,
        (object) => this.resolve(object),
        limit,
        this.encryption !== undefined,
        {
          charge: (bytes) => chargeDecodedStage(this.pageBudget, bytes),
          onDamage,
          work: (units) => paceForPage(this.pageBudget, units),
        },
      );
      return decoded;
    });
  }

  readRetainedStream(stream: PdfStream, damage: StreamDamage = 'reject'): Uint8Array {
    const retained = this.retainedStreams.get(stream)?.get(damage);
    if (retained !== undefined) return retained;
    const limit = Math.min(MAX_DECODED_STREAM_BYTES, this.remainingRetainedBytes);
    let decoded: Uint8Array;
    try {
      decoded = this.readStream(stream, limit, damage);
    } catch (error) {
      if (!(error instanceof PdfStreamLimitError) || limit === MAX_DECODED_STREAM_BYTES) {
        throw error;
      }
      this.denied = true;
      throw new PdfError('Se agotó el presupuesto de bytes que el documento puede conservar');
    }
    this.remainingRetainedBytes -= decoded.length;
    const byDamage = this.retainedStreams.get(stream) ?? new Map<StreamDamage, Uint8Array>();
    this.retainedStreams.set(stream, byDamage.set(damage, decoded));
    return decoded;
  }

  createInlineStream(dictionary: PdfDictionary, data: Uint8Array): PdfStream {
    const stream: PdfStream = { kind: 'stream', dictionary, dataStart: 0 };
    this.streamBytes.set(stream, data);
    return stream;
  }

  readImageStream(stream: PdfStream): ImageStream & { readonly damaged: boolean } {
    const data = this.readEncodedStream(stream);
    this.pageBudget?.checkDeadline();
    let damaged = false;
    const report = this.damageHandler();
    let decoded: DecodedImageStream;
    try {
      decoded = decodeStreamForImage(
        data,
        stream.dictionary,
        (object) => this.resolve(object),
        MAX_DECODED_STREAM_BYTES,
        this.encryption !== undefined,
        {
          charge: (bytes) => {
            this.pageBudget?.noteRedecodedBytes(bytes);
            this.chargeWork(bytes);
            return MAX_DECODED_STREAM_BYTES;
          },
          work: (units) => paceForPage(this.pageBudget, units),
          onDamage:
            report === undefined
              ? undefined
              : (message) => {
                  damaged = true;
                  report(message);
                },
        },
      );
    } catch (error) {
      if (error instanceof PdfStreamLimitError) this.chargeWork(MAX_DECODED_STREAM_BYTES);
      throw error;
    }
    return { ...withGlobals(this, decoded), damaged };
  }

  readPacedStream(stream: PdfStream): PacedStream {
    return {
      data: this.readEncodedStream(stream),
      pace: (units) => paceForPage(this.pageBudget, units),
      announce: (length) => this.pageBudget?.noteRedecodedBytes(length),
      reportDamage: this.damageHandler(),
    };
  }

  private onStreamDamage(damage: StreamDamage): ((message: string) => void) | undefined {
    if (damage === 'recover') return () => {};
    return damage === 'salvage' ? this.damageHandler() : undefined;
  }

  private damageHandler(): ((message: string) => void) | undefined {
    const report = this.reportDamage;
    if (report === undefined) return undefined;
    return (message) => report(`${message}; se usa lo que se pudo leer`);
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
        this.denied = true;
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

  private objectOffsets(): Float64Array {
    if (this.sortedObjectOffsets !== undefined) return this.sortedObjectOffsets;
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.kind === 'offset') count += 1;
    }
    const offsets = new Float64Array(count);
    let index = 0;
    for (const entry of this.entries.values()) {
      if (entry.kind === 'offset') offsets[index++] = entry.offset;
    }
    offsets.sort();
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
        if (isLasting(error)) this.objectStreams.set(number, { kind: 'error', error });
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
    const budget = this.pageBudget;
    const deadline = this.opening ? this.checkOpenDeadline : createOpenDeadline(this.limits);
    let bytes: Uint8Array;
    try {
      bytes = decodeStream(
        data,
        dictionary,
        (object) => this.resolve(object),
        limit,
        this.encryption !== undefined,
        { work: budget === undefined ? deadline : (units) => paceForPage(budget, units) },
      );
    } catch (error) {
      if (error instanceof PdfStreamLimitError && limit < MAX_DECODED_STREAM_BYTES) {
        this.denied = true;
      }
      throw error;
    }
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
    if (this.loading.has(number))
      throw new PdfRecursionError(`Ciclo al resolver el objeto ${number}`);
    if (this.loading.size >= MAX_RESOLUTION_DEPTH) {
      throw new PdfRecursionError('Profundidad máxima de resolución de objetos superada');
    }
    this.loading.add(number);
    try {
      return read();
    } finally {
      this.loading.delete(number);
    }
  }
}

function keepAlways(): boolean {
  return true;
}

function isLasting(error: unknown): error is PdfError {
  return error instanceof PdfError && !(error instanceof PdfRecursionError);
}

function isStreamObject(value: PdfObject): value is PdfStream {
  return typeof value === 'object' && value !== null && value.kind === 'stream';
}

function isXrefStream(value: PdfObject): boolean {
  if (!isStreamObject(value)) return false;
  const type = value.dictionary.entries.get('Type');
  return typeof type === 'object' && type !== null && type.kind === 'name' && type.value === 'XRef';
}
