import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { pdfDictionary, pdfName } from './annotation-values.ts';
import type { FormBBox } from './form-geometry.ts';
import { IDENTITY, type Matrix } from './matrix.ts';

const MAX_APPEARANCE_BYTES = 1024 * 1024;
export const MAX_PAGE_APPEARANCE_BYTES = 16 * 1024 * 1024;

const NUMBER_DECIMALS = 4;
const MAX_COORDINATE = 1e9;
const HEX_RADIX = 16;
const HEX_DIGITS = 2;

const TRANSPARENCY_GROUP = pdfDictionary([
  ['S', pdfName('Transparency')],
  ['I', true],
]);

export type GenerationBudget = { remaining: number };

export function createGenerationBudget(): GenerationBudget {
  return { remaining: MAX_PAGE_APPEARANCE_BYTES };
}

export function formatNumber(value: number): string {
  if (!(Math.abs(value) <= MAX_COORDINATE)) {
    throw new PdfError('La apariencia tiene una coordenada desmesurada');
  }
  return String(Number(value.toFixed(NUMBER_DECIMALS)));
}

export function hexString(bytes: readonly number[]): string {
  return bytes.map((byte) => byte.toString(HEX_RADIX).padStart(HEX_DIGITS, '0')).join('');
}

export class AppearanceBuilder {
  private readonly parts: string[] = [];
  private length = 0;
  private readonly fonts = new Map<PdfObject, string>();
  private readonly states: [string, PdfObject][] = [];

  constructor(private readonly budget: GenerationBudget) {}

  operator(name: string, ...operands: readonly number[]): void {
    this.write(`${operands.map(formatNumber).join(' ')} ${name}`);
  }

  write(line: string): void {
    const size = line.length + 1;
    if (this.length + size > MAX_APPEARANCE_BYTES) {
      throw new PdfError(`La apariencia generada supera el tope de ${MAX_APPEARANCE_BYTES} bytes`);
    }
    if (size > this.budget.remaining) {
      throw new PdfError(
        `Las apariencias de la página superan el tope de ${MAX_PAGE_APPEARANCE_BYTES} bytes`,
      );
    }
    this.budget.remaining -= size;
    this.length += size;
    this.parts.push(line);
  }

  fontName(font: PdfObject): string {
    const known = this.fonts.get(font);
    if (known !== undefined) return known;
    const name = `F${this.fonts.size}`;
    this.fonts.set(font, name);
    return name;
  }

  graphicsState(entries: readonly (readonly [string, PdfObject])[]): void {
    const name = `G${this.states.length}`;
    this.states.push([name, pdfDictionary(entries)]);
    this.write(`/${name} gs`);
  }

  toStream(
    document: CosDocument,
    bbox: FormBBox,
    matrix: Matrix = IDENTITY,
    group = false,
  ): PdfStream {
    const resources: PdfDictionary = pdfDictionary([
      ['Font', pdfDictionary([...this.fonts].map(([font, name]) => [name, font]))],
      ['ExtGState', pdfDictionary(this.states)],
    ]);
    const { a, b, c, d, e, f } = matrix;
    const dictionary = pdfDictionary([
      ['Subtype', pdfName('Form')],
      ['BBox', { kind: 'array', items: [bbox.left, bbox.bottom, bbox.right, bbox.top] }],
      ['Matrix', { kind: 'array', items: [a, b, c, d, e, f] }],
      ['Resources', resources],
      ...(group ? [['Group', TRANSPARENCY_GROUP] as const] : []),
    ]);
    return document.createInlineStream(dictionary, new TextEncoder().encode(this.parts.join('\n')));
  }
}
