import type { Lexer, Token } from './lexer.ts';
import type { PdfArray, PdfDictionary, PdfObject } from './objects.ts';
import { PdfError, PdfOffsetError, PdfUnrecoverableError } from './pdf-error.ts';

const MAX_NESTING_DEPTH = 256;
const KEYWORDS_AFTER_BODY: ReadonlySet<string> = new Set(['xref', 'trailer', 'startxref']);

export class ObjectParser {
  constructor(private readonly lexer: Lexer) {}

  get position(): number {
    return this.lexer.position;
  }

  parseObject(): PdfObject {
    return this.readObject(this.lexer.nextToken(), 0);
  }

  parseIndirectObject(mode: 'next-token' | 'at-offset' = 'next-token'): {
    objectNumber: number;
    generation: number;
    value: PdfObject;
  } {
    if (mode === 'at-offset' && !this.lexer.seekUnsignedIntegerStart()) {
      throw new PdfOffsetError(
        'El desplazamiento no apunta al inicio de un objeto indirecto',
        this.position,
      );
    }
    const objectNumber = this.readIndirectInteger('Se esperaba el número del objeto indirecto');
    const generation = this.readIndirectInteger('Se esperaba la generación del objeto indirecto');
    const opener = this.lexer.nextToken();
    if (opener.kind !== 'keyword' || opener.value !== 'obj') {
      throw new PdfOffsetError('Se esperaba obj', this.lexer.tokenStart);
    }

    const value = this.parseObject();
    const closer = this.lexer.nextToken();
    if (closer.kind === 'keyword' && closer.value === 'endobj') {
      return { objectNumber, generation, value };
    }
    if (this.closedWithoutEndobj(closer)) return { objectNumber, generation, value };
    if (closer.kind !== 'keyword' || closer.value !== 'stream') {
      throw new PdfError('Se esperaba endobj o stream', this.lexer.tokenStart);
    }
    if (typeof value !== 'object' || value === null || value.kind !== 'dictionary') {
      throw new PdfError('Se esperaba un diccionario antes de stream', this.lexer.tokenStart);
    }
    if (!this.lexer.consumeLineEnding()) {
      throw new PdfError('Se esperaba un fin de línea después de stream', this.position);
    }
    return {
      objectNumber,
      generation,
      value: { kind: 'stream', dictionary: value, dataStart: this.position },
    };
  }

  private closedWithoutEndobj(next: Token): boolean {
    const start = this.lexer.tokenStart;
    const found =
      next.kind === 'keyword'
        ? KEYWORDS_AFTER_BODY.has(next.value)
        : next.kind === 'number' &&
          next.isInteger &&
          this.lexer.tokenStartsWithDigit &&
          this.lexer.tryReadUnsignedInteger() !== undefined &&
          this.lexer.consumeKeyword('obj');
    if (found) this.lexer.position = start;
    return found;
  }

  private readIndirectInteger(message: string): number {
    const token = this.lexer.nextToken();
    if (token.kind !== 'number' || !token.isInteger || !this.lexer.tokenStartsWithDigit) {
      throw new PdfOffsetError(message, this.lexer.tokenStart);
    }
    return token.value;
  }

  private readObject(token: Token, depth: number): PdfObject {
    switch (token.kind) {
      case 'name':
      case 'string':
        return token;
      case 'number':
        return this.readNumber(token.value, token.isInteger);
      case 'array-open':
      case 'dictionary-open':
        if (depth >= MAX_NESTING_DEPTH) {
          throw new PdfUnrecoverableError(
            'Profundidad máxima de objetos superada',
            this.lexer.tokenStart,
          );
        }
        return token.kind === 'array-open'
          ? this.readArray(depth + 1)
          : this.readDictionary(depth + 1);
      case 'keyword':
        if (token.value === 'null') return null;
        if (token.value === 'true') return true;
        if (token.value === 'false') return false;
        break;
    }
    throw new PdfError('Se esperaba un objeto PDF', this.lexer.tokenStart);
  }

  private readNumber(value: number, isInteger: boolean): PdfObject {
    if (!isInteger || !this.lexer.tokenStartsWithDigit) return value;
    const position = this.position;
    const generation = this.lexer.tryReadUnsignedInteger();
    if (generation !== undefined && this.lexer.consumeKeyword('R')) {
      return { kind: 'reference', objectNumber: value, generation };
    }
    this.lexer.position = position;
    return value;
  }

  private readArray(depth: number): PdfArray {
    const items: PdfObject[] = [];
    for (
      let token = this.lexer.nextToken();
      token.kind !== 'array-close';
      token = this.lexer.nextToken()
    ) {
      items.push(this.readObject(token, depth));
    }
    return { kind: 'array', items };
  }

  private readDictionary(depth: number): PdfDictionary {
    const entries = new Map<string, PdfObject>();
    for (
      let key = this.lexer.nextToken();
      key.kind !== 'dictionary-close';
      key = this.lexer.nextToken()
    ) {
      if (key.kind !== 'name') {
        throw new PdfError(
          'Se esperaba un nombre como clave del diccionario',
          this.lexer.tokenStart,
        );
      }
      const value = this.readObject(this.lexer.nextToken(), depth);
      if (value === null) entries.delete(key.value);
      else entries.set(key.value, value);
    }
    return { kind: 'dictionary', entries };
  }
}
