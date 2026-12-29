import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { isActiveMask, rememberMask } from './active-mask.ts';
import { type ColorSpace, colorFromComponents, DEVICE_GRAY } from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { Color, SoftMaskHandle } from './draw-target.ts';
import { formDeviceBounds, type FormGeometry, readFormGeometry } from './form-geometry.ts';
import { renderSoftMaskForm, readXObjectSubtype } from './form-xobject.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { multiply } from './matrix.ts';
import { runWithCmykConversion } from './page-scope.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';
import { sampleTransferFunction } from './transfer-function.ts';

const CMYK_COMPONENTS = 4;
const BLACK: Color = { red: 0, green: 0, blue: 0 };

export function applyExtGStateSoftMask(
  context: InterpreterContext,
  dictionary: PdfDictionary,
  name: string,
  current: SoftMaskHandle | undefined,
): SoftMaskHandle | undefined {
  const entry = dictionary.entries.get('SMask');
  if (entry === undefined) return current;
  const document = context.document;
  const recorder = context.recorder;
  const value = document.resolve(entry);
  if (value !== null && typeof value === 'object' && value.kind === 'name') {
    if (value.value === 'None') return undefined;
    addProblem(recorder, `Valor inválido para /SMask en el estado gráfico /${name}`);
    return current;
  }
  const mask = asDictionary(value);
  if (mask === undefined) {
    addProblem(recorder, `Valor inválido para /SMask en el estado gráfico /${name}`);
    return current;
  }
  if (isActiveMask(current, mask, context)) return current;
  const subtype = readMaskSubtype(document, mask, name, recorder);
  if (subtype === 'none') return undefined;
  if (subtype === undefined) return current;
  let transfer: Float32Array | undefined;
  try {
    transfer = readTransfer(document, mask);
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(
      recorder,
      `Función de transferencia /TR no admitida en la máscara suave de /${name}: ${error.message}`,
    );
    return current;
  }
  const maskForm = readMaskForm(document, mask, name, recorder, context.resources);
  if (maskForm === undefined) return current;
  const backdrop =
    subtype === 'luminosity' ? readBackdropColor(document, maskForm, mask, name, recorder) : BLACK;
  if (backdrop === undefined) return current;
  const bounds = formDeviceBounds(
    maskForm.geometry.bbox,
    multiply(maskForm.geometry.matrix, context.graphics.ctm),
  );
  if (bounds === undefined) {
    addProblem(recorder, `El /BBox de la máscara suave de /${name} no da límites finitos`);
    return current;
  }
  const setSoftMask = context.target.setSoftMask;
  if (setSoftMask === undefined) return current;
  try {
    const handle = setSoftMask.call(
      context.target,
      (maskTarget) => {
        const direct = subtype === 'luminosity' && maskForm.directCmyk;
        runWithCmykConversion(document, direct, () => {
          renderSoftMaskForm(
            context,
            maskForm.stream,
            maskForm.name,
            maskForm.geometry,
            maskTarget,
          );
        });
      },
      { kind: subtype, backdrop, bounds, transfer },
    );
    if (handle !== undefined) rememberMask(handle, mask, context);
    return handle;
  } catch (error) {
    if (error instanceof PdfError) {
      addProblem(
        recorder,
        `No se pudo aplicar /SMask en el estado gráfico /${name}: ${error.message}`,
      );
      return current;
    }
    throw error;
  }
}

type MaskSubtype = 'alpha' | 'luminosity';

function readTransfer(document: CosDocument, mask: PdfDictionary): Float32Array | undefined {
  const entry = mask.entries.get('TR');
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value === null) return undefined;
  if (typeof value !== 'object') throw new PdfError('/TR no es una función');
  if (value.kind === 'name' && value.value === 'Identity') return undefined;
  return sampleTransferFunction(document, value);
}

function readMaskSubtype(
  document: CosDocument,
  mask: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
): MaskSubtype | 'none' | undefined {
  const entry = mask.entries.get('S');
  const value = entry === undefined ? undefined : document.resolve(entry);
  if (value !== null && typeof value === 'object' && value.kind === 'name') {
    if (value.value === 'None') return 'none';
    if (value.value === 'Alpha') return 'alpha';
    if (value.value === 'Luminosity') return 'luminosity';
  }
  addProblem(recorder, `Tipo de máscara suave inválido en el estado gráfico /${name}`);
  return undefined;
}

type MaskForm = {
  readonly stream: PdfStream;
  readonly name: string;
  readonly geometry: FormGeometry;
  readonly groupColorSpace: ColorSpace;
  readonly directCmyk: boolean;
};

function readMaskForm(
  document: CosDocument,
  mask: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
  fallbackResources: PdfDictionary | undefined,
): MaskForm | undefined {
  const entry = mask.entries.get('G');
  if (entry === undefined) {
    addProblem(recorder, `La máscara suave de /${name} no tiene /G`);
    return undefined;
  }
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'stream') {
    addProblem(recorder, `El /G de la máscara suave de /${name} no es un stream`);
    return undefined;
  }
  const subtype = readXObjectSubtype(document, value);
  if (subtype !== 'Form') {
    addProblem(recorder, `El /G de la máscara suave de /${name} no es un Form XObject`);
    return undefined;
  }
  const maskName = `SMask(${name})`;
  let geometry: FormGeometry;
  try {
    geometry = readFormGeometry(document, value, maskName);
  } catch (error) {
    if (error instanceof PdfError) {
      addProblem(recorder, error.message);
      return undefined;
    }
    throw error;
  }
  const readGroupSpace = () =>
    readMaskGroupColorSpace(document, value, geometry, recorder, maskName, fallbackResources);
  const declared = readGroupSpace();
  if (declared === undefined) return undefined;
  const directCmyk = declared.components === CMYK_COMPONENTS;
  const groupColorSpace = directCmyk
    ? runWithCmykConversion(document, true, readGroupSpace)
    : declared;
  if (groupColorSpace === undefined) return undefined;
  return { stream: value, name: maskName, geometry, groupColorSpace, directCmyk };
}

function readMaskGroupColorSpace(
  document: CosDocument,
  stream: PdfStream,
  geometry: FormGeometry,
  recorder: ProblemRecorder,
  name: string,
  fallbackResources: PdfDictionary | undefined,
): ColorSpace | undefined {
  const groupEntry = stream.dictionary.entries.get('Group');
  if (groupEntry === undefined) {
    addProblem(recorder, `El form de la máscara suave ${name} no tiene /Group`);
    return undefined;
  }
  const group = asDictionary(document.resolve(groupEntry));
  if (group === undefined) {
    addProblem(recorder, `El /Group de la máscara suave ${name} no es un diccionario`);
    return undefined;
  }
  const subtypeEntry = group.entries.get('S');
  const subtype = subtypeEntry === undefined ? undefined : document.resolve(subtypeEntry);
  if (
    subtype === null ||
    typeof subtype !== 'object' ||
    subtype.kind !== 'name' ||
    subtype.value !== 'Transparency'
  ) {
    addProblem(recorder, `El /Group de la máscara suave ${name} no es /Transparency`);
    return undefined;
  }
  const spaceEntry = group.entries.get('CS');
  if (spaceEntry === undefined) return DEVICE_GRAY;
  const resources = geometry.resources ?? fallbackResources;
  let resolution = resolveColorSpace(document, resources, spaceEntry);
  if (resolution.kind === 'supported' && resolution.space.kind === 'tint') {
    resolution = resolveColorSpace(document, resources, spaceEntry, false);
  }
  const space = resolution.kind === 'supported' ? resolution.space : undefined;
  if (space === undefined || ['indexed', 'tint', 'none'].includes(space.kind)) {
    const reason = resolution.kind === 'unsupported' ? resolution.problem : 'familia no válida';
    addProblem(recorder, `Espacio de color no admitido en la máscara suave ${name}: ${reason}`);
    return undefined;
  }
  return space;
}

function readBackdropColor(
  document: CosDocument,
  maskForm: MaskForm,
  mask: PdfDictionary,
  name: string,
  recorder: ProblemRecorder,
): Color | undefined {
  const entry = mask.entries.get('BC');
  if (entry === undefined) return BLACK;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    addProblem(recorder, `Valor inválido para /BC en la máscara suave de /${name}`);
    return undefined;
  }
  const space = maskForm.groupColorSpace;
  const count = space.components;
  if (value.items.length !== count) {
    addProblem(
      recorder,
      `El número de componentes de /BC no coincide con el espacio de la máscara /${name}; se usa el negro`,
    );
    return BLACK;
  }
  const components = new Float64Array(count);
  for (let index = 0; index < count; index++) {
    const item = value.items[index];
    const component = item === undefined ? undefined : document.resolve(item);
    if (typeof component !== 'number' || !Number.isFinite(component)) {
      addProblem(recorder, `Valor inválido para /BC en la máscara suave de /${name}`);
      return undefined;
    }
    components[index] = component;
  }
  return colorFromComponents(space, components);
}
