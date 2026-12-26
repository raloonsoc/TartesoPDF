import type { PdfArray, PdfDictionary, PdfName, PdfString } from '../cos/objects.ts';
import { type ContentTokenizer, nextContentToken, type TokenKind } from './content-tokenizer.ts';
import { addProblem, type ProblemRecorder } from './problem-report.ts';

export type Operand = null | boolean | number | PdfName | PdfString | PdfArray | PdfDictionary;

export const MAX_OPERAND_DEPTH = 32;
const MAX_COLLECTION_ITEMS = 65_536;

const IGNORED = Symbol('ignored');
const FAILED = Symbol('failed');

type ParsedValue = Operand | typeof IGNORED | typeof FAILED;
type CollectionKind = 'array' | 'dictionary';

export function isOperandToken(kind: TokenKind): boolean {
  switch (kind) {
    case 'number':
    case 'name':
    case 'string':
    case 'boolean':
    case 'null':
    case 'array-open':
    case 'dictionary-open':
      return true;
    default:
      return false;
  }
}

export function readOperand(
  tokenizer: ContentTokenizer,
  recorder: ProblemRecorder,
): Operand | undefined {
  const kind = tokenizer.token.kind;
  if (!isOperandToken(kind)) return undefined;
  const result = parseValueFromToken(tokenizer, kind, 0, recorder);
  if (result === IGNORED || result === FAILED) return undefined;
  return result;
}

function parseValueFromToken(
  tokenizer: ContentTokenizer,
  kind: TokenKind,
  depth: number,
  recorder: ProblemRecorder,
): ParsedValue {
  const token = tokenizer.token;
  switch (kind) {
    case 'number':
      return token.number;
    case 'boolean':
      return token.boolean;
    case 'null':
      return null;
    case 'name':
      return { kind: 'name', value: token.text };
    case 'string':
      return { kind: 'string', bytes: token.bytes };
    case 'array-open':
      if (depth >= MAX_OPERAND_DEPTH) {
        addProblem(recorder, `Se superó la profundidad máxima de ${MAX_OPERAND_DEPTH} en un array`);
        skipCollection(tokenizer, 'array');
        return IGNORED;
      }
      return parseArray(tokenizer, depth + 1, recorder);
    case 'dictionary-open':
      if (depth >= MAX_OPERAND_DEPTH) {
        addProblem(
          recorder,
          `Se superó la profundidad máxima de ${MAX_OPERAND_DEPTH} en un diccionario`,
        );
        skipCollection(tokenizer, 'dictionary');
        return IGNORED;
      }
      return parseDictionary(tokenizer, depth + 1, recorder);
    case 'malformed':
      addProblem(recorder, token.text);
      return FAILED;
    default:
      addProblem(recorder, 'Se esperaba un objeto PDF en el content stream');
      return FAILED;
  }
}

function parseArray(
  tokenizer: ContentTokenizer,
  depth: number,
  recorder: ProblemRecorder,
): ParsedValue {
  const items: Operand[] = [];
  for (;;) {
    const kind = nextContentToken(tokenizer);
    if (kind === 'end') {
      addProblem(recorder, 'Array sin cerrar en el content stream');
      return FAILED;
    }
    if (kind === 'array-close') return { kind: 'array', items };
    if (kind === 'dictionary-close') {
      addProblem(recorder, 'Cierre de diccionario inesperado dentro de un array');
      skipCollection(tokenizer, 'array');
      return FAILED;
    }
    if (kind === 'malformed') {
      addProblem(recorder, tokenizer.token.text);
      skipCollection(tokenizer, 'array');
      return FAILED;
    }
    if (items.length >= MAX_COLLECTION_ITEMS) {
      addProblem(
        recorder,
        `Un array del content stream supera el tope de ${MAX_COLLECTION_ITEMS} elementos`,
      );
      skipCollection(tokenizer, 'array');
      return FAILED;
    }
    if (!isOperandToken(kind)) {
      addProblem(recorder, 'Se esperaba un objeto dentro de un array del content stream');
      skipCollection(tokenizer, 'array');
      return FAILED;
    }
    const value = parseValueFromToken(tokenizer, kind, depth, recorder);
    if (value === FAILED) {
      skipCollection(tokenizer, 'array');
      return FAILED;
    }
    if (value === IGNORED) continue;
    items.push(value);
  }
}

function parseDictionary(
  tokenizer: ContentTokenizer,
  depth: number,
  recorder: ProblemRecorder,
): ParsedValue {
  const entries = new Map<string, Operand>();
  let entryCount = 0;
  for (;;) {
    const keyKind = nextContentToken(tokenizer);
    if (keyKind === 'end') {
      addProblem(recorder, 'Diccionario sin cerrar en el content stream');
      return FAILED;
    }
    if (keyKind === 'dictionary-close') return { kind: 'dictionary', entries };
    if (keyKind === 'malformed') {
      addProblem(recorder, tokenizer.token.text);
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    if (keyKind === 'array-close') {
      addProblem(recorder, 'Cierre de array inesperado dentro de un diccionario');
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    if (keyKind !== 'name') {
      addProblem(recorder, 'Se esperaba un nombre como clave de un diccionario del content stream');
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    if (entryCount >= MAX_COLLECTION_ITEMS) {
      addProblem(
        recorder,
        `Un diccionario del content stream supera el tope de ${MAX_COLLECTION_ITEMS} entradas`,
      );
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    entryCount += 1;
    const key = tokenizer.token.text;
    const valueKind = nextContentToken(tokenizer);
    if (valueKind === 'end') {
      addProblem(recorder, 'Diccionario sin cerrar en el content stream');
      return FAILED;
    }
    if (valueKind === 'dictionary-close') {
      addProblem(recorder, 'Falta el valor de una clave del diccionario del content stream');
      return FAILED;
    }
    if (valueKind === 'malformed') {
      addProblem(recorder, tokenizer.token.text);
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    if (valueKind === 'array-close') {
      addProblem(recorder, 'Cierre de array inesperado dentro de un diccionario');
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    if (!isOperandToken(valueKind)) {
      addProblem(recorder, 'Se esperaba un objeto dentro de un diccionario del content stream');
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    const value = parseValueFromToken(tokenizer, valueKind, depth, recorder);
    if (value === FAILED) {
      skipCollection(tokenizer, 'dictionary');
      return FAILED;
    }
    if (value === IGNORED) continue;
    if (value === null) entries.delete(key);
    else entries.set(key, value);
  }
}

function skipCollection(tokenizer: ContentTokenizer, target: CollectionKind): void {
  let arrays = 0;
  let dictionaries = 0;
  for (;;) {
    const kind = nextContentToken(tokenizer);
    if (kind === 'end') return;
    if (kind === 'array-open') {
      arrays += 1;
      continue;
    }
    if (kind === 'dictionary-open') {
      dictionaries += 1;
      continue;
    }
    if (kind === 'array-close') {
      if (target === 'array' && arrays === 0) return;
      if (arrays > 0) arrays -= 1;
      continue;
    }
    if (kind === 'dictionary-close') {
      if (target === 'dictionary' && dictionaries === 0) return;
      if (dictionaries > 0) dictionaries -= 1;
    }
  }
}
