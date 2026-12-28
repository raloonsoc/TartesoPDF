import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { type CidCollection, cidCollectionFor, loadCidUnicode } from '../fonts/cid-unicode.ts';
import { FontError } from '../fonts/font-error.ts';
import { type ToUnicodeMap, parseToUnicodeMap } from '../fonts/to-unicode-map.ts';
import type { FontProblemReporter } from './simple-font.ts';
import { closesCharacterMap, readProvenStream } from './proven-stream.ts';

const UNICODE_CMAP = /^Uni.*-(UCS2|UTF16)-/;
const BMP_CODE_LENGTH = 2;
const SURROGATE_CODE_LENGTH = 4;
const HIGH_SURROGATE_START = 0xd800;
const LOW_SURROGATE_START = 0xdc00;
const SURROGATE_END = 0xdfff;
const CODE_UNIT_MODULUS = 0x10000;
const MAX_SYSTEM_INFO_BYTES = 64;

export function readCidCollection(
  document: CosDocument,
  descendant: PdfDictionary,
): CidCollection | undefined {
  const entry = descendant.entries.get('CIDSystemInfo');
  if (entry === undefined) return undefined;
  const info = asDictionary(document.resolve(entry));
  if (info === undefined) return undefined;
  return cidCollectionFor(
    readText(document, info, 'Registry'),
    readText(document, info, 'Ordering'),
  );
}

function readText(document: CosDocument, info: PdfDictionary, key: string): string | undefined {
  const entry = info.entries.get(key);
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'string') return undefined;
  return String.fromCharCode(...value.bytes.subarray(0, MAX_SYSTEM_INFO_BYTES));
}

function textFromUnicodeCode(code: number, length: number): string | undefined {
  if (length === BMP_CODE_LENGTH) {
    if (code >= HIGH_SURROGATE_START && code <= SURROGATE_END) return undefined;
    return String.fromCharCode(code);
  }
  if (length !== SURROGATE_CODE_LENGTH) return undefined;
  const high = Math.floor(code / CODE_UNIT_MODULUS);
  const low = code % CODE_UNIT_MODULUS;
  if (high < HIGH_SURROGATE_START || high >= LOW_SURROGATE_START) return undefined;
  if (low < LOW_SURROGATE_START || low > SURROGATE_END) return undefined;
  return String.fromCharCode(high, low);
}

function cidText(
  collection: CidCollection,
  cmapName: string | undefined,
  code: number,
  length: number,
  cid: number,
): string | undefined {
  if (cmapName !== undefined && UNICODE_CMAP.test(cmapName)) {
    return textFromUnicodeCode(code, length);
  }
  return loadCidUnicode(collection)(cid);
}

export type CidTextSourceOptions = {
  readonly document: CosDocument;
  readonly name: string;
  readonly reporter: FontProblemReporter;
  readonly toUnicodeObject: PdfObject | undefined;
  readonly collection: CidCollection | undefined;
  readonly cmapName: string | undefined;
};

export class CidTextSource {
  private checked = false;
  private toUnicodeMap: ToUnicodeMap | undefined;
  private glyphOrder: ((cid: number) => string | undefined) | undefined;

  constructor(private readonly options: CidTextSourceOptions) {}

  useGlyphOrder(order: (cid: number) => string | undefined): void {
    this.glyphOrder = order;
  }

  text(code: number, length: number, cid: number): string | undefined {
    return this.mappedText(code, length) ?? this.collectionText(code, length, cid);
  }

  mappedText(code: number, length: number): string | undefined {
    this.ensureToUnicode();
    return this.toUnicodeMap?.lookup(code, length);
  }

  mappedTargets(): Iterable<string> {
    this.ensureToUnicode();
    return this.toUnicodeMap?.targets() ?? [];
  }

  collectionText(code: number, length: number, cid: number): string | undefined {
    const { collection, cmapName } = this.options;
    if (collection === undefined) return this.glyphOrder?.(cid);
    try {
      return cidText(collection, cmapName, code, length, cid);
    } catch (error) {
      if (!(error instanceof FontError)) throw error;
      this.report('el texto', error.message);
      return undefined;
    }
  }

  private report(subject: string, detail: string): void {
    this.options.reporter.report(
      `No se pudo leer ${subject} de la fuente /${this.options.name}: ${detail}`,
    );
  }

  private ensureToUnicode(): void {
    if (this.checked) return;
    this.checked = true;
    const { document, toUnicodeObject } = this.options;
    if (toUnicodeObject === undefined) return;
    try {
      const value = document.resolve(toUnicodeObject);
      if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
        throw new FontError('El /ToUnicode no es un stream');
      }
      const { bytes, recovered } = readProvenStream(document, value, closesCharacterMap);
      if (recovered) {
        this.options.reporter.report(
          `El /ToUnicode de la fuente /${this.options.name} está dañado: su stream falla la comprobación`,
        );
      }
      const result = parseToUnicodeMap(bytes);
      this.toUnicodeMap = result.map;
      if (result.error !== undefined) this.report('/ToUnicode', result.error);
    } catch (error) {
      if (!(error instanceof PdfError || error instanceof FontError)) {
        this.checked = false;
        throw error;
      }
      this.report('/ToUnicode', error.message);
    }
  }
}
