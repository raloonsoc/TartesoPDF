import { openContentSource } from '../cos/content-source.ts';
import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError, PdfStreamLimitError } from '../cos/pdf-error.ts';
import type {
  DeviceBounds,
  DrawTarget,
  RepeatableGroup,
  TransparencyGroupRequest,
} from './draw-target.ts';
import { type FormGeometry, formDeviceBounds, readFormGeometry } from './form-geometry.ts';
import { formLook } from './form-look.ts';
import type { GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { multiply } from './matrix.ts';
import { runNestedContent } from './nested-content.ts';
import { addProblem } from './problem-report.ts';
import { formClip, guardThinForm } from './thin-form.ts';
import { markTranslucentCell } from './transfer.ts';

export const MAX_FORM_DEPTH = 64;
export const MAX_FORM_BYTES = 64 * 1024 * 1024;

const FORM_WORK = 1024;

export type FormTransparencyGroup = {
  readonly isolated: boolean;
  readonly knockout: boolean;
};

type PreparedForm = {
  readonly geometry: FormGeometry;
  readonly bytes: Uint8Array | undefined;
};

export function readXObjectSubtype(document: CosDocument, stream: PdfStream): string | undefined {
  const entry = stream.dictionary.entries.get('Subtype');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}

export function readFormTransparencyGroup(
  document: CosDocument,
  stream: PdfStream,
  recorder: InterpreterContext['recorder'],
  name: string,
): FormTransparencyGroup | undefined {
  const entry = stream.dictionary.entries.get('Group');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  const dictionary = asDictionary(value);
  if (dictionary === undefined) {
    addProblem(recorder, `Se esperaba un diccionario en /Group del Form XObject /${name}`);
    return undefined;
  }
  const subtypeEntry = dictionary.entries.get('S');
  const subtype = subtypeEntry === undefined ? undefined : document.resolve(subtypeEntry);
  if (
    subtype === null ||
    typeof subtype !== 'object' ||
    subtype.kind !== 'name' ||
    subtype.value !== 'Transparency'
  ) {
    addProblem(recorder, `Grupo de transparencia no admitido en el Form XObject /${name}`);
    return undefined;
  }
  return {
    isolated: readGroupBoolean(document, dictionary, 'I', recorder, name),
    knockout: readGroupBoolean(document, dictionary, 'K', recorder, name),
  };
}

function readGroupBoolean(
  document: CosDocument,
  dictionary: PdfDictionary,
  key: string,
  recorder: InterpreterContext['recorder'],
  name: string,
): boolean {
  const entry = dictionary.entries.get(key);
  if (entry === undefined) return false;
  const value = document.resolve(entry);
  if (typeof value === 'boolean') return value;
  addProblem(recorder, `Valor inválido para /${key} en el grupo del Form XObject /${name}`);
  return false;
}

export function drawFormXObject(
  context: InterpreterContext,
  stream: PdfStream,
  name: string,
): void {
  const prepared = prepareFormContent(context, stream, name);
  const { geometry, bytes } = prepared;
  const group = readFormTransparencyGroup(context.document, stream, context.recorder, name);
  const parentGraphics = context.graphics;
  const translucentGroup =
    group !== undefined &&
    (parentGraphics.fillAlpha !== 1 ||
      parentGraphics.blendMode !== 'normal' ||
      parentGraphics.softMask !== undefined);
  if (translucentGroup) markTranslucentCell(parentGraphics);
  const localGraphics: GraphicsState = {
    ...parentGraphics,
    ctm: multiply(geometry.matrix, parentGraphics.ctm),
    defaultMatrix: multiply(geometry.matrix, parentGraphics.ctm),
    ...(group === undefined
      ? {}
      : { fillAlpha: 1, strokeAlpha: 1, blendMode: 'normal', softMask: undefined }),
    transferBlocked: parentGraphics.transferBlocked || translucentGroup,
  };
  const beginGroup = context.target.beginTransparencyGroup;
  const endGroup = context.target.endTransparencyGroup;
  let groupStarted = false;
  if (group !== undefined && beginGroup !== undefined && endGroup !== undefined) {
    const bounds: DeviceBounds | undefined = formDeviceBounds(geometry.bbox, localGraphics.ctm);
    if (bounds === undefined) {
      addProblem(context.recorder, `El /BBox del Form XObject /${name} no da límites finitos`);
    } else {
      const request: TransparencyGroupRequest = {
        bounds,
        isolated: group.isolated,
        knockout: group.knockout,
        alpha: parentGraphics.fillAlpha,
        blendMode: parentGraphics.blendMode,
        softMask: parentGraphics.softMask,
      };
      if (drawAsRepeated(context, stream, prepared, localGraphics, request)) return;
      beginGroup.call(context.target, request);
      groupStarted = true;
    }
  }

  let failure: unknown;
  try {
    runNestedContent(
      context,
      {
        graphics: localGraphics,
        resources: geometry.resources ?? context.resources,
        target: guardThinForm(context.target, geometry.bbox, localGraphics.ctm),
      },
      () => {
        runForm(context, stream, geometry, bytes);
      },
    );
  } catch (error) {
    failure = error;
  }
  if (groupStarted) {
    try {
      endGroup?.call(context.target);
    } catch (error) {
      if (failure === undefined) failure = error;
      else if (error instanceof PdfError) addProblem(context.recorder, error.message);
      else failure = error;
    }
  }
  if (failure !== undefined) throw failure;
}

function drawAsRepeated(
  context: InterpreterContext,
  stream: PdfStream,
  { geometry, bytes }: PreparedForm,
  graphics: GraphicsState,
  request: TransparencyGroupRequest,
): boolean {
  const { bbox, resources } = geometry;
  if (!request.isolated || request.knockout || resources === undefined) return false;
  const group: RepeatableGroup = {
    request,
    form: stream,
    box: bbox,
    matrix: graphics.ctm,
    look: () => formLook(context, graphics),
  };
  const drawn = context.target.drawRepeatedGroup?.(group, (tile, ctm) => {
    const known = context.recorder.problemCount;
    const target = guardThinForm(tile, bbox, ctm);
    runNestedContent(
      context,
      { graphics: { ...graphics, ctm, defaultMatrix: ctm }, resources, target },
      () => {
        runForm(context, stream, geometry, bytes);
      },
    );
    return context.recorder.problemCount === known;
  });
  return drawn ?? false;
}

export function renderSoftMaskForm(
  context: InterpreterContext,
  stream: PdfStream,
  name: string,
  geometry: FormGeometry,
  maskTarget: DrawTarget,
): void {
  const prepared = prepareFormContent(context, stream, name, geometry);
  const parentGraphics = context.graphics;
  const ctm = multiply(prepared.geometry.matrix, parentGraphics.ctm);
  const graphics: GraphicsState = {
    ...parentGraphics,
    ctm,
    defaultMatrix: ctm,
    fillAlpha: 1,
    strokeAlpha: 1,
    blendMode: 'normal',
    softMask: undefined,
    transfer: undefined,
    transferBlocked: true,
    cell: undefined,
  };
  runNestedContent(
    context,
    {
      graphics,
      resources: prepared.geometry.resources ?? context.resources,
      target: guardThinForm(maskTarget, prepared.geometry.bbox, ctm),
      colorLocked: false,
    },
    () => {
      runForm(context, stream, prepared.geometry, prepared.bytes);
    },
  );
}

function runForm(
  context: InterpreterContext,
  stream: PdfStream,
  geometry: FormGeometry,
  bytes: Uint8Array | undefined,
): void {
  const { active } = context.formState;
  active.add(stream);
  try {
    const { path, matrix } = formClip(geometry.bbox, context.graphics.ctm);
    context.target.clipPath?.(path, 'nonzero', matrix);
    if (bytes === undefined) interpretByParts(context, stream);
    else context.interpretContent(bytes);
  } finally {
    active.delete(stream);
  }
}

function interpretByParts(context: InterpreterContext, stream: PdfStream): void {
  const source = openContentSource(context.document, stream);
  try {
    context.interpretChunked(source);
  } finally {
    source.close();
  }
}

export function readFormGeometryForMask(
  document: CosDocument,
  stream: PdfStream,
  name: string,
): FormGeometry {
  return readFormGeometry(document, stream, name);
}

function prepareFormContent(
  context: InterpreterContext,
  stream: PdfStream,
  name: string,
  knownGeometry?: FormGeometry,
): PreparedForm {
  const state = context.formState;
  if (state.active.has(stream)) {
    throw new PdfError(`Ciclo de anidamiento en el Form XObject /${name}`);
  }
  if (state.active.size >= MAX_FORM_DEPTH) {
    throw new PdfError(
      `El anidamiento de Form XObjects supera el tope de profundidad de ${MAX_FORM_DEPTH}`,
    );
  }
  context.document.chargeWork(FORM_WORK);
  if (state.failed.has(stream)) throw new PdfError(`No se pudo leer el Form XObject /${name}`);
  const geometry = knownGeometry ?? readFormGeometry(context.document, stream, name);
  const known = state.streamBytes.get(stream);
  if (known !== undefined || state.chunked.has(stream)) return { geometry, bytes: known };
  let bytes: Uint8Array;
  try {
    bytes = context.document.readStream(stream, MAX_FORM_BYTES - state.bytes, 'salvage');
  } catch (error) {
    if (error instanceof PdfStreamLimitError) {
      state.chunked.add(stream);
      return { geometry, bytes: undefined };
    }
    if (error instanceof PdfError) state.failed.add(stream);
    throw error;
  }
  state.bytes += bytes.length;
  state.streamBytes.set(stream, bytes);
  return { geometry, bytes };
}
