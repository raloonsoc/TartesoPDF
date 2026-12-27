import type { PdfDictionary } from '../cos/objects.ts';
import { fallbackCandidates } from './field-fallback-fonts.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { addProblem } from './problem-report.ts';
import type { PdfFont } from './simple-font.ts';

const SIMPLE_CODES = 256;
const TWO_BYTE_CODES = 0x10000;
const CODE_WORK = 16;
const CHARACTER_WORK = 64;
const BYTE_SIZE = 256;

export type FieldGlyph = {
  readonly text: string;
  readonly font: PdfDictionary;
  readonly code: readonly number[];
  readonly advance: number;
};

type ReverseIndex = { readonly codes: Map<string, readonly number[]>; next: number };

const reverseIndexes = new WeakMap<PdfFont, ReverseIndex>();

export class FieldFont {
  private readonly glyphs = new Map<string, FieldGlyph | undefined>();

  constructor(
    private readonly context: InterpreterContext,
    private readonly primary: PdfDictionary,
  ) {}

  shape(text: string): readonly FieldGlyph[] {
    const shaped: FieldGlyph[] = [];
    for (const character of text) {
      this.context.document.chargeWork(CHARACTER_WORK);
      if (!this.glyphs.has(character)) this.glyphs.set(character, this.find(character));
      const glyph = this.glyphs.get(character);
      if (glyph !== undefined) shaped.push(glyph);
    }
    return shaped;
  }

  private find(character: string): FieldGlyph | undefined {
    const own = this.fromPrimary(character);
    if (own !== undefined) return own;
    const codePoint = character.codePointAt(0) ?? 0;
    let textOnly: FieldGlyph | undefined;
    for (const candidate of fallbackCandidates(codePoint)) {
      const font = this.load(candidate.dictionary);
      const bytes = candidate.codeBytes(codePoint) ?? this.codeBytes(font, character);
      if (bytes === undefined) continue;
      const code = codeValue(bytes);
      const advance = font.advance(code, bytes.length);
      const glyph = { text: character, font: candidate.dictionary, code: bytes, advance };
      if (shows(font, code, bytes.length, character)) return glyph;
      textOnly = glyph;
    }
    addProblem(
      this.context.recorder,
      `Ninguna fuente puede mostrar el carácter U+${codePoint.toString(16).toUpperCase().padStart(4, '0')} de un campo`,
    );
    return textOnly;
  }

  private fromPrimary(character: string): FieldGlyph | undefined {
    const font = this.load(this.primary);
    if (!font.usable) return undefined;
    const bytes = this.codeBytes(font, character);
    if (bytes === undefined) return undefined;
    const code = codeValue(bytes);
    if (!shows(font, code, bytes.length, character)) return undefined;
    const advance = font.advance(code, bytes.length);
    return { text: character, font: this.primary, code: bytes, advance };
  }

  private load(dictionary: PdfDictionary): PdfFont {
    return this.context.fonts.getFont(dictionary, this.context.recorder).font;
  }

  private codeBytes(font: PdfFont, character: string): readonly number[] | undefined {
    const natural = this.naturalCode(font, character);
    if (natural !== undefined) return natural;
    let index = reverseIndexes.get(font);
    if (index === undefined) {
      index = { codes: new Map(), next: 0 };
      reverseIndexes.set(font, index);
    }
    const limit = font.composite ? SIMPLE_CODES + TWO_BYTE_CODES : SIMPLE_CODES;
    while (!index.codes.has(character) && index.next < limit) {
      this.context.document.chargeWork(CODE_WORK);
      const bytes = candidateBytes(index.next);
      const text = unicodeOf(font, bytes);
      if (text !== undefined && !index.codes.has(text)) index.codes.set(text, bytes);
      index.next += 1;
    }
    return index.codes.get(character);
  }

  private naturalCode(font: PdfFont, character: string): readonly number[] | undefined {
    const natural = character.codePointAt(0) ?? TWO_BYTE_CODES;
    if (natural >= (font.composite ? TWO_BYTE_CODES : SIMPLE_CODES)) return undefined;
    const bytes = font.composite ? twoBytes(natural) : [natural];
    return unicodeOf(font, bytes) === character ? bytes : undefined;
  }
}

function twoBytes(code: number): readonly number[] {
  return [Math.floor(code / BYTE_SIZE), code % BYTE_SIZE];
}

function candidateBytes(position: number): readonly number[] {
  return position < SIMPLE_CODES ? [position] : twoBytes(position - SIMPLE_CODES);
}

function codeValue(bytes: readonly number[]): number {
  return bytes.reduce((total, byte) => total * BYTE_SIZE + byte, 0);
}

function unicodeOf(font: PdfFont, bytes: readonly number[]): string | undefined {
  if (font.composite) {
    const decoded = { code: 0, length: 0 };
    if (!font.decode(Uint8Array.from(bytes), 0, bytes.length, decoded)) return undefined;
    if (decoded.length !== bytes.length) return undefined;
  }
  return font.unicode(codeValue(bytes), bytes.length);
}

function shows(font: PdfFont, code: number, length: number, character: string): boolean {
  if (font.type3 !== undefined) return true;
  if (character.trim() === '') return font.advance(code, length) > 0;
  return font.outline(code, length) !== undefined;
}
