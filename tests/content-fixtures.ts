import { CosDocument } from '../src/cos/document.ts';
import { type Page, readPages } from '../src/cos/page-tree.ts';
import type {
  Color,
  DrawTarget,
  FillRule,
  GlyphRun,
  StrokeStyle,
} from '../src/content/draw-target.ts';
import {
  type ContentReport,
  type InterpretOptions,
  interpretPage,
} from '../src/content/interpreter.ts';
import { IDENTITY, type Matrix } from '../src/content/matrix.ts';
import { PathVerb, type Path } from '../src/content/path.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();
const CATALOG = '<< /Type /Catalog /Pages 2 0 R >>';
const CONTENT_BASE = 100;

export type ContentStreamFixture = string | Uint8Array | PdfFixture;

export type ContentOptions = {
  readonly contents?: ContentStreamFixture | readonly ContentStreamFixture[];
  readonly contentsEntry?: string;
  readonly resources?: string;
  readonly extraObjects?: readonly (readonly [number, PdfFixture])[];
};

export type FillCall = {
  readonly path: Path;
  readonly rule: FillRule;
  readonly matrix: Matrix;
  readonly color: Color;
};

export type StrokeCall = {
  readonly path: Path;
  readonly style: StrokeStyle;
  readonly matrix: Matrix;
  readonly color: Color;
};

export type ImageCall = {
  readonly image: {
    readonly width: number;
    readonly height: number;
    rows(): Iterator<Uint8Array>;
  };
  readonly matrix: Matrix;
};

export type ClipCall = {
  readonly path: Path;
  readonly rule: FillRule;
  readonly matrix: Matrix;
};

export type Recording = {
  readonly target: DrawTarget;
  readonly fills: FillCall[];
  readonly strokes: StrokeCall[];
  readonly runs: GlyphRun[];
  readonly images: ImageCall[];
  readonly clips: ClipCall[];
  readonly calls: string[];
};

export type Interpreted = {
  readonly document: CosDocument;
  readonly page: Page;
  readonly recording: Recording;
  readonly report: ContentReport;
};

function isFixtureList(
  value: ContentStreamFixture | readonly ContentStreamFixture[],
): value is readonly ContentStreamFixture[] {
  return Array.isArray(value);
}

export function contentFixture(fixture: ContentStreamFixture): PdfFixture {
  if (typeof fixture === 'string') {
    return { dictionary: '', data: encoder.encode(fixture) };
  }
  if (fixture instanceof Uint8Array) return { dictionary: '', data: fixture };
  return fixture;
}

export function buildContentPage(options: ContentOptions): {
  readonly document: CosDocument;
  readonly page: Page;
} {
  const objects = new Map<number, PdfFixture>();
  objects.set(1, CATALOG);
  for (const [number, object] of options.extraObjects ?? []) objects.set(number, object);
  let contentsEntry = options.contentsEntry ?? '';
  if (options.contents !== undefined && options.contentsEntry === undefined) {
    const fixtures = isFixtureList(options.contents) ? options.contents : [options.contents];
    const references: number[] = [];
    for (const [index, fixture] of fixtures.entries()) {
      const number = CONTENT_BASE + index;
      objects.set(number, contentFixture(fixture));
      references.push(number);
    }
    contentsEntry =
      references.length === 1
        ? `/Contents ${references[0]} 0 R`
        : `/Contents [${references.map((number) => `${number} 0 R`).join(' ')}]`;
  } else if (options.contentsEntry !== undefined) {
    contentsEntry = `/Contents ${options.contentsEntry}`;
  }
  const resources = options.resources === undefined ? '' : ` /Resources ${options.resources}`;
  objects.set(2, `<< /Type /Page /MediaBox [0 0 300 400]${resources} ${contentsEntry} >>`);
  const document = CosDocument.open(buildClassicPdf(objects, '/Root 1 0 R'));
  const [page] = readPages(document);
  if (page === undefined || page.kind !== 'page') {
    throw new Error('Se esperaba una página válida en la prueba');
  }
  return { document, page };
}

export function createRecordingTarget(): Recording {
  const fills: FillCall[] = [];
  const strokes: StrokeCall[] = [];
  const runs: GlyphRun[] = [];
  const images: ImageCall[] = [];
  const clips: ClipCall[] = [];
  const calls: string[] = [];
  const target: DrawTarget = {
    fillPath(path, rule, matrix, color) {
      calls.push('fill');
      fills.push({ path, rule, matrix, color });
    },
    strokePath(path, style, matrix, color) {
      calls.push('stroke');
      strokes.push({ path, style, matrix, color });
    },
    showGlyphs(run) {
      calls.push('showGlyphs');
      runs.push(run);
    },
    drawImage(image, matrix) {
      calls.push('drawImage');
      images.push({ image, matrix });
    },
    clipPath(path, rule, matrix) {
      clips.push({ path, rule, matrix });
    },
  };
  return { target, fills, strokes, runs, images, clips, calls };
}

export function interpretContent(
  options: ContentOptions,
  initialMatrix: Matrix = IDENTITY,
  interpretOptions?: InterpretOptions,
): Interpreted {
  const { document, page } = buildContentPage(options);
  const recording = createRecordingTarget();
  const report = interpretPage(
    document,
    page,
    initialMatrix,
    recording.target,
    undefined,
    interpretOptions,
  );
  return { document, page, recording, report };
}

const VERB_NAMES: Readonly<Record<number, string>> = {
  [PathVerb.move]: 'move',
  [PathVerb.line]: 'line',
  [PathVerb.quadratic]: 'quadratic',
  [PathVerb.cubic]: 'cubic',
  [PathVerb.close]: 'close',
};

const POINTS_PER_VERB: Readonly<Record<number, number>> = {
  [PathVerb.move]: 1,
  [PathVerb.line]: 1,
  [PathVerb.quadratic]: 2,
  [PathVerb.cubic]: 3,
  [PathVerb.close]: 0,
};

export function describePath(path: Path): readonly (readonly (string | number)[])[] {
  const result: (string | number)[][] = [];
  let pointIndex = 0;
  for (const verb of path.verbs) {
    const name = VERB_NAMES[verb] ?? 'desconocido';
    const count = POINTS_PER_VERB[verb] ?? 0;
    const item: (string | number)[] = [name];
    for (let index = 0; index < count * 2; index += 1) {
      item.push(path.points[pointIndex] ?? 0);
      pointIndex += 1;
    }
    result.push(item);
  }
  return result;
}

export function concatenateBytes(...chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}
