import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { DeviceBounds, DrawTarget } from './draw-target.ts';
import {
  createBBoxPath,
  type FormGeometry,
  formDeviceBounds,
  readFormGeometry,
} from './form-geometry.ts';
import { createGraphicsStateStack, type GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { multiply } from './matrix.ts';
import { createPathState } from './path-builder.ts';
import { addProblem } from './problem-report.ts';
import { createTextObjectState } from './text-state.ts';

export const MAX_FORM_DEPTH = 64;
export const MAX_FORM_INVOCATIONS = 10_000;
export const MAX_FORM_BYTES = 64 * 1024 * 1024;

export type FormTransparencyGroup = {
  readonly isolated: boolean;
  readonly knockout: boolean;
};

type PreparedForm = {
  readonly geometry: FormGeometry;
  readonly bytes: Uint8Array;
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
  const localGraphics: GraphicsState = {
    ...parentGraphics,
    ctm: multiply(geometry.matrix, parentGraphics.ctm),
    defaultMatrix: multiply(geometry.matrix, parentGraphics.ctm),
    ...(group === undefined
      ? {}
      : { fillAlpha: 1, strokeAlpha: 1, blendMode: 'normal', softMask: undefined }),
  };
  const beginGroup = context.target.beginTransparencyGroup;
  const endGroup = context.target.endTransparencyGroup;
  let groupStarted = false;
  if (group !== undefined && beginGroup !== undefined && endGroup !== undefined) {
    const bounds: DeviceBounds | undefined = formDeviceBounds(geometry.bbox, localGraphics.ctm);
    if (bounds === undefined) {
      addProblem(context.recorder, `El /BBox del Form XObject /${name} no da límites finitos`);
    } else {
      beginGroup.call(context.target, {
        bounds,
        isolated: group.isolated,
        knockout: group.knockout,
        alpha: parentGraphics.fillAlpha,
        blendMode: parentGraphics.blendMode,
        softMask: parentGraphics.softMask,
      });
      groupStarted = true;
    }
  }

  const localStack = createGraphicsStateStack();
  const localPath = createPathState(context.recorder);
  const localText = createTextObjectState();
  localText.glyphCount = context.textObject.glyphCount;
  localText.glyphLimitReported = context.textObject.glyphLimitReported;
  const parentStack = context.stack;
  const parentPath = context.path;
  const parentText = context.textObject;
  const parentResources = context.resources;
  const parentBxDepth = context.bxDepth;
  const guardClips = targetGuardsClips(context.target);
  if (guardClips) context.target.saveClip?.();
  const state = context.formState;

  let failure: unknown;
  try {
    context.graphics = localGraphics;
    context.stack = localStack;
    context.path = localPath;
    context.textObject = localText;
    context.resources = geometry.resources ?? parentResources;
    context.bxDepth = 0;
    state.active.add(stream);
    context.target.clipPath?.(createBBoxPath(geometry.bbox), 'nonzero', localGraphics.ctm);
    context.interpretContent(bytes);
  } catch (error) {
    failure = error;
  } finally {
    state.active.delete(stream);
    parentText.glyphCount = localText.glyphCount;
    parentText.glyphLimitReported = localText.glyphLimitReported;
    context.graphics = parentGraphics;
    context.stack = parentStack;
    context.path = parentPath;
    context.textObject = parentText;
    context.resources = parentResources;
    context.bxDepth = parentBxDepth;
    if (guardClips) restoreGuards(context.target, localStack.saved.length);
    if (groupStarted) {
      try {
        endGroup?.call(context.target);
      } catch (error) {
        if (failure === undefined) failure = error;
        else if (error instanceof PdfError) addProblem(context.recorder, error.message);
        else failure = error;
      }
    }
  }
  if (failure !== undefined) throw failure;
}

export function renderSoftMaskForm(
  context: InterpreterContext,
  stream: PdfStream,
  name: string,
  geometry: FormGeometry,
  maskTarget: DrawTarget,
): void {
  const prepared = prepareFormContent(context, stream, name, geometry);
  const parentTarget = context.target;
  const parentGraphics = context.graphics;
  const localGraphics: GraphicsState = {
    ...parentGraphics,
    ctm: multiply(prepared.geometry.matrix, parentGraphics.ctm),
    defaultMatrix: multiply(prepared.geometry.matrix, parentGraphics.ctm),
    fillAlpha: 1,
    strokeAlpha: 1,
    blendMode: 'normal',
    softMask: undefined,
  };
  const localStack = createGraphicsStateStack();
  const localPath = createPathState(context.recorder);
  const localText = createTextObjectState();
  localText.glyphCount = context.textObject.glyphCount;
  localText.glyphLimitReported = context.textObject.glyphLimitReported;
  const parentStack = context.stack;
  const parentPath = context.path;
  const parentText = context.textObject;
  const parentResources = context.resources;
  const parentBxDepth = context.bxDepth;
  const state = context.formState;
  const guardClips = targetGuardsClips(maskTarget);
  if (guardClips) maskTarget.saveClip?.();

  let failure: unknown;
  try {
    context.target = maskTarget;
    context.graphics = localGraphics;
    context.stack = localStack;
    context.path = localPath;
    context.textObject = localText;
    context.resources = prepared.geometry.resources ?? parentResources;
    context.bxDepth = 0;
    state.active.add(stream);
    maskTarget.clipPath?.(createBBoxPath(prepared.geometry.bbox), 'nonzero', localGraphics.ctm);
    context.interpretContent(prepared.bytes);
  } catch (error) {
    failure = error;
  } finally {
    state.active.delete(stream);
    parentText.glyphCount = localText.glyphCount;
    parentText.glyphLimitReported = localText.glyphLimitReported;
    context.target = parentTarget;
    context.graphics = parentGraphics;
    context.stack = parentStack;
    context.path = parentPath;
    context.textObject = parentText;
    context.resources = parentResources;
    context.bxDepth = parentBxDepth;
    if (guardClips) {
      for (let index = 0; index < localStack.saved.length; index += 1) {
        maskTarget.restoreClip?.();
      }
    }
  }
  if (failure !== undefined) throw failure;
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
  if (state.invocations >= MAX_FORM_INVOCATIONS) {
    throw new PdfError(
      `La página supera el tope de ${MAX_FORM_INVOCATIONS} invocaciones de Form XObject`,
    );
  }
  state.invocations += 1;
  if (state.failed.has(stream)) throw new PdfError(`No se pudo leer el Form XObject /${name}`);
  const geometry = knownGeometry ?? readFormGeometry(context.document, stream, name);
  let bytes: Uint8Array;
  try {
    bytes = context.document.readStream(stream, MAX_FORM_BYTES - state.bytes);
  } catch (error) {
    if (error instanceof PdfError) state.failed.add(stream);
    throw error;
  }
  state.bytes += bytes.length;
  return { geometry, bytes };
}

function targetGuardsClips(target: DrawTarget): boolean {
  return target.saveClip !== undefined && target.restoreClip !== undefined;
}

function restoreGuards(target: DrawTarget, localSavedCount: number): void {
  for (let index = 0; index < localSavedCount; index += 1) {
    target.restoreClip?.();
  }
  target.restoreClip?.();
}
