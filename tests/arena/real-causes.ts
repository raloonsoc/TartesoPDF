import { CLASSES, type PageClass } from './report.ts';

export const CAUSES = [
  { id: 'type3', label: 'Fuentes Type 3' },
  { id: 'color-spaces-functions', label: 'Espacios de color y funciones' },
  { id: 'meshes', label: 'Mallas de color y sombreados no admitidos' },
  { id: 'filters', label: 'Filtros de stream no admitidos' },
  { id: 'non-embedded-fonts', label: 'Fuentes sin programa incrustado' },
  { id: 'direct-masks', label: 'Máscaras directas de imagen' },
  { id: 'damaged-fonts', label: 'Programas de fuente dañados o ilegibles' },
  { id: 'annotations', label: 'Anotaciones no dibujadas' },
  { id: 'soft-masks', label: 'Máscaras suaves con funciones o componentes no admitidos' },
  { id: 'images', label: 'Imágenes sin espacio de color o mal formadas' },
  { id: 'patterns', label: 'Mosaicos de patrón fuera de límite' },
  { id: 'content-stream', label: 'Content stream dañado o con sintaxis inválida' },
  { id: 'document-structure', label: 'Estructura del documento dañada o no admitida' },
  { id: 'clipping', label: 'Presupuesto de recorte agotado' },
  { id: 'no-warning', label: 'Sin aviso ni anotación detectada' },
  { id: 'other', label: 'Otros avisos no clasificados' },
] as const;

export type CauseId = (typeof CAUSES)[number]['id'];

export type ScoreEntry = {
  readonly name: string;
  readonly pageClass: PageClass;
  readonly message: string;
};

export type PageDiagnosis = {
  readonly problemCount: number;
  readonly problems: readonly string[];
};

export type AnnotationObservation = {
  readonly different: boolean;
  readonly distinct: number;
  readonly ink: number;
};

export type CauseTally = {
  readonly id: CauseId;
  readonly label: string;
  readonly pages: number;
};

export type PageVerdict = {
  readonly pageClass: PageClass;
  readonly cause: CauseId;
};

export type ClassificationResult = {
  readonly judged: number;
  readonly failed: number;
  readonly causes: readonly CauseTally[];
  readonly pages: Readonly<Record<string, PageVerdict>>;
};

export class RealCausesError extends Error {
  override readonly name = 'RealCausesError';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isPageClass(value: unknown): value is PageClass {
  return typeof value === 'string' && CLASSES.some((pageClass) => pageClass === value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function causeLabel(id: CauseId): string {
  const cause = CAUSES.find((entry) => entry.id === id);
  if (cause === undefined) return id;
  return cause.label;
}

export function defineRecordEntry<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

export function classifyMessage(message: string): CauseId | undefined {
  if (message.includes('es Type3 y no está admitida')) return 'type3';
  if (
    message.startsWith('El espacio de color ') ||
    message.startsWith('Espacio de color no admitido:') ||
    message.startsWith('Espacio de color del sombreado no admitido:') ||
    message.startsWith('Función PDF de tipo ')
  ) {
    return 'color-spaces-functions';
  }
  if (message.startsWith('Sombreado de tipo ') && message.endsWith(' no admitido')) {
    return 'meshes';
  }
  if (
    message.startsWith('Las máscaras de imagen directas todavía no se admiten') ||
    message.startsWith('/Mask debe ser un stream de imagen') ||
    message.startsWith('/Mask: la máscara por rango de color')
  ) {
    return 'direct-masks';
  }
  if (
    message.startsWith('Función de transferencia /TR no admitida') ||
    message.startsWith('El número de componentes de /BC no coincide')
  ) {
    return 'soft-masks';
  }
  if (message.includes(' no tiene un programa de fuente incrustado')) {
    return 'non-embedded-fonts';
  }
  if (message.includes('filtro no admitido:')) return 'filters';
  if (
    message.startsWith('No se pudo leer el programa de la fuente') ||
    message.startsWith('No se pudo leer el glifo ')
  ) {
    return 'damaged-fonts';
  }
  if (
    message.startsWith('La imagen no tiene /ColorSpace') ||
    (message.startsWith('Imagen /') && message.includes(' inválida:')) ||
    message.startsWith('Se esperaba un entero positivo en /Width')
  ) {
    return 'images';
  }
  if (message.startsWith('El mosaico del patrón supera')) return 'patterns';
  if (
    message.startsWith('Content stream roto: El stream Flate') ||
    message.startsWith('Número inválido en el content stream') ||
    message.startsWith('Operandos incorrectos para el operador TJ') ||
    message.startsWith('Se esperaba un objeto dentro de un array del content stream')
  ) {
    return 'content-stream';
  }
  if (
    message.startsWith('Subsección xref fuera del intervalo') ||
    message.startsWith('Diccionario de cifrado inválido o perdido al reconstruir la xref') ||
    message.startsWith('El árbol de páginas repite el objeto') ||
    message.startsWith('El objeto indirecto no coincide con la entrada xref') ||
    message.startsWith('Se esperaba endobj o stream')
  ) {
    return 'document-structure';
  }
  if (message.startsWith('No se pudo aplicar el recorte:')) return 'clipping';
  return undefined;
}

export function classifyPage(
  pageClass: PageClass,
  problems: readonly string[],
  annotationDifferent: boolean | undefined,
): CauseId | undefined {
  if (pageClass === 'bien') return undefined;
  for (const problem of problems) {
    const cause = classifyMessage(problem);
    if (cause !== undefined) return cause;
  }
  if (problems.length === 0) {
    return annotationDifferent === true ? 'annotations' : 'no-warning';
  }
  return 'other';
}

export function parseScore(raw: unknown): readonly ScoreEntry[] {
  if (!isRecord(raw)) {
    throw new RealCausesError('las puntuaciones deben ser un objeto de páginas');
  }
  const entries: ScoreEntry[] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (name.trim().length === 0) {
      throw new RealCausesError('las puntuaciones contienen un nombre de página vacío');
    }
    if (!isUnknownArray(value) || value.length !== 2) {
      throw new RealCausesError(
        `puntuación mal formada para ${name}: se esperaba [clase, mensaje]`,
      );
    }
    const pageClass = value[0];
    const message = value[1];
    if (!isPageClass(pageClass)) {
      throw new RealCausesError(`clase desconocida en la puntuación de ${name}`);
    }
    if (typeof message !== 'string') {
      throw new RealCausesError(`mensaje no textual en la puntuación de ${name}`);
    }
    entries.push({ name, pageClass, message });
  }
  return entries;
}

export function parseDiagnostics(raw: unknown): ReadonlyMap<string, PageDiagnosis> {
  if (!isRecord(raw)) {
    throw new RealCausesError('los diagnósticos deben ser un objeto de páginas');
  }
  const diagnostics = new Map<string, PageDiagnosis>();
  for (const [name, value] of Object.entries(raw)) {
    if (!isUnknownArray(value) || value.length !== 3) {
      throw new RealCausesError(
        `diagnóstico mal formado para ${name}: se esperaba [clase, número de problemas, lista]`,
      );
    }
    const pageClass = value[0];
    const problemCount = value[1];
    const problems = value[2];
    if (!isPageClass(pageClass)) {
      throw new RealCausesError(`clase desconocida en el diagnóstico de ${name}`);
    }
    if (
      typeof problemCount !== 'number' ||
      !Number.isSafeInteger(problemCount) ||
      problemCount < 0
    ) {
      throw new RealCausesError(`recuento de problemas inválido en el diagnóstico de ${name}`);
    }
    if (!isUnknownArray(problems)) {
      throw new RealCausesError(`lista de problemas no válida en el diagnóstico de ${name}`);
    }
    const list: string[] = [];
    for (const problem of problems) {
      if (typeof problem !== 'string') {
        throw new RealCausesError(`problema no textual en el diagnóstico de ${name}`);
      }
      list.push(problem);
    }
    diagnostics.set(name, { problemCount, problems: list });
  }
  return diagnostics;
}

export function parseAnnotations(raw: unknown): ReadonlyMap<string, AnnotationObservation> {
  if (!isRecord(raw)) {
    throw new RealCausesError('las anotaciones deben ser un objeto de páginas');
  }
  const annotations = new Map<string, AnnotationObservation>();
  for (const [name, value] of Object.entries(raw)) {
    if (!isRecord(value)) {
      throw new RealCausesError(`comprobación de anotaciones mal formada para ${name}`);
    }
    const different = value.different;
    const distinct = value.distinct;
    const ink = value.ink;
    if (typeof different !== 'boolean') {
      throw new RealCausesError(`falta "different" en la comprobación de anotaciones de ${name}`);
    }
    if (!isFiniteNumber(distinct) || !isFiniteNumber(ink)) {
      throw new RealCausesError(
        `medidas no numéricas en la comprobación de anotaciones de ${name}`,
      );
    }
    annotations.set(name, { different, distinct, ink });
  }
  return annotations;
}

export function classifyResults(
  score: readonly ScoreEntry[],
  diagnostics: ReadonlyMap<string, PageDiagnosis>,
  annotations: ReadonlyMap<string, AnnotationObservation>,
): ClassificationResult {
  const counts = new Map<CauseId, number>();
  const pages: Record<string, PageVerdict> = {};
  let failed = 0;
  for (const entry of score) {
    if (entry.pageClass === 'bien') continue;
    const diagnosis = diagnostics.get(entry.name);
    if (diagnosis === undefined) {
      throw new RealCausesError(`falta el diagnóstico de ${entry.name}`);
    }
    let annotationDifferent: boolean | undefined;
    if (diagnosis.problems.length === 0) {
      const annotation = annotations.get(entry.name);
      if (annotation === undefined) {
        throw new RealCausesError(`falta la comprobación de anotaciones para ${entry.name}`);
      }
      annotationDifferent = annotation.different;
    }
    const cause = classifyPage(entry.pageClass, diagnosis.problems, annotationDifferent);
    if (cause === undefined) {
      throw new RealCausesError(`no se pudo clasificar el fallo de ${entry.name}`);
    }
    failed += 1;
    counts.set(cause, (counts.get(cause) ?? 0) + 1);
    defineRecordEntry(pages, entry.name, { pageClass: entry.pageClass, cause });
  }
  const causes: CauseTally[] = [...counts.entries()]
    .map(([id, count]) => ({ id, label: causeLabel(id), pages: count }))
    .sort((left, right) => right.pages - left.pages || compareText(left.id, right.id));
  return { judged: score.length, failed, causes, pages };
}
