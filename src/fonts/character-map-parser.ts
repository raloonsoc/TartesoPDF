import {
  bytesToBigEndian,
  createCmapTokenizer,
  nextCmapToken,
  type CmapTokenKind,
  type CmapTokenizer,
} from './cmap-lexer.ts';

export const MAX_CMAP_BYTES = 8 * 1024 * 1024;
export const MAX_CMAP_TOKENS = 2_000_000;
const MAX_CMAP_CODE_LENGTH = 4;
const MAX_CMAP_BLOCK_ENTRIES = 500_000;

export type CodespaceRange = {
  readonly length: number;
  readonly low: number;
  readonly high: number;
};

export type CidRangeDefinition = {
  readonly length: number;
  readonly start: number;
  readonly end: number;
  readonly cidStart: number;
  readonly order: number;
};

export type CidCharDefinition = {
  readonly length: number;
  readonly code: number;
  readonly cid: number;
  readonly order: number;
};

export type ParsedCharacterMap = {
  name: string | undefined;
  wMode: number | undefined;
  useCmapName: string | undefined;
  readonly codespaces: CodespaceRange[];
  readonly cidChars: CidCharDefinition[];
  readonly cidRanges: CidRangeDefinition[];
  error: string | undefined;
};

type ParserState = {
  readonly tokenizer: CmapTokenizer;
  readonly result: ParsedCharacterMap;
  tokens: number;
  nextOrder: number;
  entryCount: number;
  error: string | undefined;
  fatal: boolean;
  useCmapName: string | undefined;
  wMode: number | undefined;
};
function recordError(state: ParserState, message: string): void {
  if (state.error === undefined) state.error = message;
}

function diagnose(state: ParserState, message: string): void {
  recordError(state, message);
}

function fail(state: ParserState, message: string): void {
  recordError(state, message);
  state.fatal = true;
}

function advanceToken(state: ParserState): CmapTokenKind | undefined {
  if (state.tokens >= MAX_CMAP_TOKENS) {
    fail(state, `El CMap supera el tope de ${MAX_CMAP_TOKENS} tokens`);
    return undefined;
  }
  state.tokens += 1;
  const kind = nextCmapToken(state.tokenizer);
  if (kind === 'error') {
    fail(state, state.tokenizer.token.text);
    return undefined;
  }
  return kind;
}

function parseCodespaceRange(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, 'Bloque begincodespacerange truncado');
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === 'endcodespacerange') return;
    if (kind !== 'string') continue;
    const lowBytes = state.tokenizer.token.bytes;
    const length = lowBytes.length;
    const low = bytesToBigEndian(lowBytes);
    const highKind = advanceToken(state);
    if (highKind === undefined) return;
    if (highKind === 'end') {
      fail(state, 'Bloque begincodespacerange truncado');
      return;
    }
    if (highKind === 'word' && state.tokenizer.token.text === 'endcodespacerange') {
      diagnose(state, 'Rango de códigos CMap incompleto');
      return;
    }
    if (highKind !== 'string') {
      diagnose(state, 'Rango de códigos CMap inválido');
      continue;
    }
    const highBytes = state.tokenizer.token.bytes;
    if (
      low === undefined ||
      highBytes.length !== length ||
      length < 1 ||
      length > MAX_CMAP_CODE_LENGTH
    ) {
      diagnose(state, 'Rango de códigos CMap con longitudes inválidas');
      continue;
    }
    const high = bytesToBigEndian(highBytes);
    if (high === undefined || low > high) {
      diagnose(state, 'Rango de códigos CMap con límites inválidos');
      continue;
    }
    state.result.codespaces.push({ length, low, high });
  }
}

function countEntry(state: ParserState): boolean {
  state.entryCount += 1;
  if (state.entryCount > MAX_CMAP_BLOCK_ENTRIES) {
    fail(state, `El CMap supera el tope de ${MAX_CMAP_BLOCK_ENTRIES} entradas`);
    return false;
  }
  return true;
}

function parseCidCharBlock(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, 'Bloque begincidchar truncado');
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === 'endcidchar') return;
    if (kind !== 'string') continue;
    const sourceBytes = state.tokenizer.token.bytes;
    const length = sourceBytes.length;
    const code = bytesToBigEndian(sourceBytes);
    const cidKind = advanceToken(state);
    if (cidKind === undefined) return;
    if (cidKind === 'end') {
      fail(state, 'Bloque begincidchar truncado');
      return;
    }
    if (cidKind === 'word' && state.tokenizer.token.text === 'endcidchar') {
      diagnose(state, 'Entrada cidchar incompleta en CMap');
      return;
    }
    if (cidKind !== 'number') {
      diagnose(state, 'Entrada cidchar inválida en CMap');
      continue;
    }
    const cid = state.tokenizer.token.number;
    if (
      code === undefined ||
      length < 1 ||
      length > MAX_CMAP_CODE_LENGTH ||
      !Number.isInteger(cid) ||
      cid < 0
    ) {
      diagnose(state, 'Entrada cidchar inválida en CMap');
      continue;
    }
    if (!countEntry(state)) return;
    state.result.cidChars.push({ length, code, cid, order: state.nextOrder });
    state.nextOrder += 1;
  }
}

function parseCidRangeBlock(state: ParserState): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, 'Bloque begincidrange truncado');
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === 'endcidrange') return;
    if (kind !== 'string') continue;
    const startBytes = state.tokenizer.token.bytes;
    const length = startBytes.length;
    const start = bytesToBigEndian(startBytes);
    const endKind = advanceToken(state);
    if (endKind === undefined) return;
    if (endKind === 'end') {
      fail(state, 'Bloque begincidrange truncado');
      return;
    }
    if (endKind === 'word' && state.tokenizer.token.text === 'endcidrange') {
      diagnose(state, 'Entrada cidrange incompleta en CMap');
      return;
    }
    if (endKind !== 'string') {
      diagnose(state, 'Entrada cidrange inválida en CMap');
      continue;
    }
    const endBytes = state.tokenizer.token.bytes;
    const end = bytesToBigEndian(endBytes);
    const cidKind = advanceToken(state);
    if (cidKind === undefined) return;
    if (cidKind === 'end') {
      fail(state, 'Bloque begincidrange truncado');
      return;
    }
    if (cidKind === 'word' && state.tokenizer.token.text === 'endcidrange') {
      diagnose(state, 'Entrada cidrange incompleta en CMap');
      return;
    }
    if (cidKind !== 'number') {
      diagnose(state, 'Entrada cidrange inválida en CMap');
      continue;
    }
    const cidStart = state.tokenizer.token.number;
    if (
      start === undefined ||
      end === undefined ||
      endBytes.length !== length ||
      length < 1 ||
      length > MAX_CMAP_CODE_LENGTH ||
      start > end ||
      !Number.isInteger(cidStart) ||
      cidStart < 0
    ) {
      diagnose(state, 'Entrada cidrange inválida en CMap');
      continue;
    }
    if (!countEntry(state)) return;
    state.result.cidRanges.push({ length, start, end, cidStart, order: state.nextOrder });
    state.nextOrder += 1;
  }
}

function skipBlock(state: ParserState, endWord: string): void {
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined) return;
    if (kind === 'end') {
      fail(state, `Bloque ${endWord} truncado en CMap`);
      return;
    }
    if (kind === 'word' && state.tokenizer.token.text === endWord) return;
  }
}

function readPrologValue(state: ParserState, key: 'CMapName' | 'WMode'): void {
  const valueKind = advanceToken(state);
  if (valueKind === undefined) return;
  if (valueKind === 'end') {
    fail(state, 'CMap truncado en el prólogo');
    return;
  }
  if (key === 'CMapName') {
    if (valueKind === 'name') state.result.name = state.tokenizer.token.text;
    else diagnose(state, 'Nombre de CMap inválido');
    return;
  }
  if (valueKind === 'number') state.wMode = state.tokenizer.token.number;
  else diagnose(state, 'WMode inválido en CMap');
}

export function parseCharacterMapSource(bytes: Uint8Array): ParsedCharacterMap {
  const result: ParsedCharacterMap = {
    name: undefined,
    wMode: undefined,
    useCmapName: undefined,
    codespaces: [],
    cidChars: [],
    cidRanges: [],
    error: undefined,
  };
  if (bytes.length > MAX_CMAP_BYTES) {
    result.error = `El CMap supera el tope de ${MAX_CMAP_BYTES} bytes`;
    return result;
  }
  const state: ParserState = {
    tokenizer: createCmapTokenizer(bytes),
    result,
    tokens: 0,
    nextOrder: 0,
    entryCount: 0,
    error: undefined,
    fatal: false,
    useCmapName: undefined,
    wMode: undefined,
  };
  let previousName: string | undefined;
  for (;;) {
    const kind = advanceToken(state);
    if (kind === undefined || kind === 'end') break;
    const token = state.tokenizer.token;
    if (kind === 'name') {
      if (token.text === 'CMapName' || token.text === 'WMode') {
        readPrologValue(state, token.text);
        previousName = undefined;
        if (state.fatal) break;
        continue;
      }
      previousName = token.text;
      continue;
    }
    if (kind === 'word') {
      const word = token.text;
      if (word === 'usecmap' && previousName !== undefined) {
        state.useCmapName = previousName;
        previousName = undefined;
        continue;
      }
      previousName = undefined;
      if (word === 'begincodespacerange') parseCodespaceRange(state);
      else if (word === 'begincidchar') parseCidCharBlock(state);
      else if (word === 'begincidrange') parseCidRangeBlock(state);
      else if (
        word.length > 5 &&
        word !== 'begincmap' &&
        word !== 'endcmap' &&
        word.startsWith('begin')
      ) {
        skipBlock(state, `end${word.slice(5)}`);
      }
      if (state.fatal) break;
      continue;
    }
    previousName = undefined;
  }
  result.useCmapName = state.useCmapName;
  result.wMode = state.wMode;
  result.error = state.error;
  return result;
}
