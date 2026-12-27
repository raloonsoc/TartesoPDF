import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { FontError } from '../fonts/font-error.ts';
import type { FontProblemReporter } from './simple-font.ts';

const MAX_CID_TO_GID_BYTES = 512 * 1024;

export type CidToGidMap = {
  glyphForCid(cid: number): number | undefined;
  remaps(): boolean;
};

type MapState = 'identity' | 'stream' | 'invalid';

class LazyCidToGidMap implements CidToGidMap {
  private checked = false;
  private state: MapState = 'identity';
  private bytes: Uint8Array | undefined;
  private issue: string | undefined;

  constructor(
    private readonly document: CosDocument,
    private readonly object: PdfObject | undefined,
    private readonly name: string,
    private readonly reporter: FontProblemReporter,
  ) {}

  glyphForCid(cid: number): number | undefined {
    if (!Number.isInteger(cid) || cid < 0) return undefined;
    this.ensure();
    if (this.issue !== undefined) this.reporter.report(this.issue);
    if (this.state === 'identity') return cid;
    if (this.state === 'invalid') return undefined;
    const bytes = this.bytes;
    if (bytes === undefined) return undefined;
    const index = cid * 2;
    if (!Number.isSafeInteger(index) || index + 1 >= bytes.length) return undefined;
    return (bytes[index] ?? 0) * 256 + (bytes[index + 1] ?? 0);
  }

  remaps(): boolean {
    this.ensure();
    return this.state !== 'identity';
  }

  private ensure(): void {
    if (this.checked) return;
    this.checked = true;
    const object = this.object;
    if (object === undefined) {
      this.state = 'identity';
      return;
    }
    try {
      const value = this.document.resolve(object);
      if (value !== null && typeof value === 'object' && value.kind === 'name') {
        if (value.value === 'Identity') {
          this.state = 'identity';
          return;
        }
        this.state = 'invalid';
        this.issue = `El /CIDToGIDMap de la fuente /${this.name} no admite el nombre /${value.value}`;
        return;
      }
      if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
        this.state = 'invalid';
        this.issue = `El /CIDToGIDMap de la fuente /${this.name} no es un stream ni /Identity`;
        return;
      }
      const bytes = this.document.readRetainedStream(value);
      if (bytes.length > MAX_CID_TO_GID_BYTES) {
        this.state = 'invalid';
        this.issue = `El /CIDToGIDMap de la fuente /${this.name} supera el tope de ${MAX_CID_TO_GID_BYTES} bytes`;
        return;
      }
      this.state = 'stream';
      this.bytes = bytes;
      if (bytes.length % 2 !== 0) {
        this.issue = `El /CIDToGIDMap de la fuente /${this.name} tiene una longitud impar y está truncado`;
      }
    } catch (error) {
      if (error instanceof FontError || error instanceof PdfError) {
        this.state = 'invalid';
        this.issue = `No se pudo leer /CIDToGIDMap de la fuente /${this.name}: ${error.message}`;
        return;
      }
      throw error;
    }
  }
}

export function createCidToGidMap(
  document: CosDocument,
  object: PdfObject | undefined,
  name: string,
  reporter: FontProblemReporter,
): CidToGidMap {
  return new LazyCidToGidMap(document, object, name, reporter);
}
