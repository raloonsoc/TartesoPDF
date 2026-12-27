import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { nameEntry } from './annotation-values.ts';
import type { Placement } from './annotation-placement.ts';
import type { FormBBox } from './form-geometry.ts';
import { writeFreeText } from './free-text-appearance.ts';
import { AppearanceBuilder, type GenerationBudget } from './generated-appearance.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { IDENTITY } from './matrix.ts';
import { type Composite, createMarkup, type Markup, markupBounds } from './markup-values.ts';
import { ICON_SIDE, writeNoteIcon } from './note-icon-appearance.ts';
import { writeFigure, writeInk, writeLink, writeVertices } from './shape-appearance.ts';
import { writeTextMarkup } from './text-markup-appearance.ts';

type MarkupRequest = {
  readonly annotation: PdfDictionary;
  readonly form: PdfDictionary | undefined;
  readonly budget: GenerationBudget;
};

export type PlacedAppearance = {
  readonly stream: PdfStream;
  readonly rectangle: Placement | undefined;
  readonly composite: Composite | undefined;
};

export function generateMarkupAppearance(
  context: InterpreterContext,
  request: MarkupRequest,
): PlacedAppearance | undefined {
  const { document } = context;
  const { annotation } = request;
  const write = writerFor(nameEntry(document, annotation, 'Subtype'));
  if (write === undefined) return undefined;
  const builder = new AppearanceBuilder(request.budget);
  const markup = createMarkup(document, annotation, builder, context.recorder);
  if (write === 'note') return noteAppearance(context, markup);
  write(context, markup, request.form);
  const bounds = markupBounds(markup);
  return finish(context, markup, boxOf(bounds), bounds);
}

function noteAppearance(context: InterpreterContext, markup: Markup): PlacedAppearance {
  writeNoteIcon(markup);
  const bbox = { left: 0, bottom: 0, right: ICON_SIDE, top: ICON_SIDE };
  const { left, bottom, width, height } = markup.rectangle;
  const rectangle =
    width > 0 && height > 0
      ? markup.rectangle
      : { left, bottom: bottom + height - ICON_SIDE, width: ICON_SIDE, height: ICON_SIDE };
  return finish(context, markup, bbox, rectangle);
}

function finish(
  context: InterpreterContext,
  markup: Markup,
  bbox: FormBBox,
  rectangle: Placement,
): PlacedAppearance {
  const { composite } = markup.group;
  const grouped = composite !== undefined;
  const stream = markup.builder.toStream(context.document, bbox, IDENTITY, grouped);
  return { stream, rectangle, composite };
}

type Writer = (
  context: InterpreterContext,
  markup: Markup,
  form: PdfDictionary | undefined,
) => void;

function writerFor(subtype: string | undefined): Writer | 'note' | undefined {
  switch (subtype) {
    case 'Highlight':
    case 'Underline':
    case 'StrikeOut':
    case 'Squiggly':
      return (_context, markup) => writeTextMarkup(markup, subtype);
    case 'Square':
    case 'Circle':
      return (_context, markup) => writeFigure(markup, subtype);
    case 'Line':
    case 'Polygon':
    case 'PolyLine':
      return (_context, markup) => writeVertices(markup, subtype);
    case 'Ink':
      return (_context, markup) => writeInk(markup);
    case 'Link':
      return (_context, markup) => writeLink(markup);
    case 'FreeText':
      return writeFreeText;
    case 'Text':
      return 'note';
    default:
      return undefined;
  }
}

function boxOf({ left, bottom, width, height }: Placement): FormBBox {
  return { left, bottom, right: left + width, top: bottom + height };
}
