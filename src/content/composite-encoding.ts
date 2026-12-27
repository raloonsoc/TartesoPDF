import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfName, PdfObject, PdfStream } from '../cos/objects.ts';
import { PdfError } from '../cos/pdf-error.ts';
import { MAX_USECMAP_DEPTH, loadPredefinedCmap } from '../fonts/cmap-resources.ts';
import { type CharacterMap, buildCharacterMap } from '../fonts/character-map.ts';
import { parseCharacterMapSource } from '../fonts/character-map-parser.ts';
import { FontError } from '../fonts/font-error.ts';

function isName(value: PdfObject): value is PdfName {
  return value !== null && typeof value === 'object' && value.kind === 'name';
}

function embeddedIssuesMessage(name: string, detail: string): string {
  return `No se pudo leer el CMap incrustado de la fuente /${name}: ${detail}`;
}

function loadEmbeddedCmap(
  document: CosDocument,
  stream: PdfStream,
  name: string,
  issues: string[],
  visiting: Set<PdfStream>,
  depth: number,
  chainNames: readonly string[],
): CharacterMap {
  if (visiting.has(stream)) throw new FontError('Ciclo en /UseCMap de un CMap incrustado');
  if (depth > MAX_USECMAP_DEPTH) {
    throw new FontError(`La cadena usecmap supera el tope de ${MAX_USECMAP_DEPTH}`);
  }
  const bytes = document.readRetainedStream(stream);
  const definition = parseCharacterMapSource(bytes);
  if (definition.error !== undefined) {
    issues.push(embeddedIssuesMessage(name, definition.error));
  }
  const names = definition.name === undefined ? chainNames : [...chainNames, definition.name];
  let base: CharacterMap | undefined;
  const dictionaryUse = stream.dictionary.entries.get('UseCMap');
  let useName: string | undefined;
  let useStream: PdfStream | undefined;
  if (dictionaryUse !== undefined) {
    const value = document.resolve(dictionaryUse);
    if (value !== null && typeof value === 'object') {
      if (isName(value)) useName = value.value;
      else if (value.kind === 'stream') useStream = value;
      else issues.push(embeddedIssuesMessage(name, 'El /UseCMap no es un nombre ni un stream'));
    } else {
      issues.push(embeddedIssuesMessage(name, 'El /UseCMap no es un nombre ni un stream'));
    }
  } else if (definition.useCmapName !== undefined) {
    useName = definition.useCmapName;
  }
  if (useStream !== undefined) {
    visiting.add(stream);
    try {
      base = loadEmbeddedCmap(document, useStream, name, issues, visiting, depth + 1, names);
    } catch (error) {
      if (error instanceof FontError || error instanceof PdfError) {
        issues.push(embeddedIssuesMessage(name, error.message));
      } else {
        throw error;
      }
    } finally {
      visiting.delete(stream);
    }
  } else if (useName !== undefined) {
    if (names.includes(useName)) {
      issues.push(embeddedIssuesMessage(name, `Ciclo en usecmap con /${useName}`));
    } else {
      try {
        base = loadPredefinedCmap(useName, names);
      } catch (error) {
        if (error instanceof FontError) {
          issues.push(embeddedIssuesMessage(name, error.message));
        } else {
          throw error;
        }
      }
    }
  }
  let wMode = definition.wMode;
  const wModeEntry = stream.dictionary.entries.get('WMode');
  if (wModeEntry !== undefined) {
    const value = document.resolve(wModeEntry);
    if (typeof value === 'number' && Number.isFinite(value)) wMode = value;
  }
  const effective = wMode === definition.wMode ? definition : { ...definition, wMode };
  return buildCharacterMap(effective, base);
}

export function loadCompositeEncoding(
  document: CosDocument,
  dictionary: PdfDictionary,
  name: string,
  issues: string[],
): CharacterMap | undefined {
  const encodingObject = dictionary.entries.get('Encoding');
  if (encodingObject === undefined) {
    issues.push(`La fuente Type0 /${name} no tiene /Encoding`);
    return undefined;
  }
  const encoding = document.resolve(encodingObject);
  if (encoding === null || typeof encoding !== 'object') {
    issues.push(`El /Encoding de la fuente Type0 /${name} no es válido`);
    return undefined;
  }
  if (encoding.kind === 'name') {
    try {
      return loadPredefinedCmap(encoding.value);
    } catch (error) {
      if (error instanceof FontError) {
        issues.push(
          `No se pudo cargar el CMap /${encoding.value} de la fuente /${name}: ${error.message}`,
        );
        return undefined;
      }
      throw error;
    }
  }
  if (encoding.kind === 'stream') {
    try {
      return loadEmbeddedCmap(document, encoding, name, issues, new Set(), 0, []);
    } catch (error) {
      if (error instanceof FontError || error instanceof PdfError) {
        issues.push(embeddedIssuesMessage(name, error.message));
        return undefined;
      }
      throw error;
    }
  }
  issues.push(`El /Encoding de la fuente Type0 /${name} no es un CMap válido`);
  return undefined;
}
