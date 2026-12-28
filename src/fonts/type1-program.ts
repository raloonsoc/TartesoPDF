import type { FontTransform } from './font-transform.ts';
import { baseEncoding } from './encodings.ts';
import { FontError } from './font-error.ts';
import {
  type Token,
  decryptCharstring,
  decryptCipher,
  decodeEexecData,
  EEXEC_KEY,
  findEexec,
  MAX_CHARSTRING_BYTES,
  MAX_PROGRAM_BYTES,
  nextToken,
  parseInteger,
  parseReal,
  RANDOM_PREFIX_LENGTH,
  skipOneWhitespace,
  unwrapPfb,
} from './type1-stream.ts';

export type Type1Program = {
  readonly subrs: readonly Uint8Array[];
  readonly glyphNames: readonly string[];
  readonly glyphByName: ReadonlyMap<string, number>;
  readonly charStrings: readonly Uint8Array[];
  readonly encodingNames: readonly (string | undefined)[];
  readonly codeToGlyph: Int32Array;
  readonly unitsPerEm: number;
  readonly transform: FontTransform | undefined;
};

const MAX_GLYPHS = 65_535;

const MAX_SUBRS = 65_535;

const MAX_LEN_IV = 32;

const DEFAULT_LEN_IV = 4;

const DEFAULT_UNITS_PER_EM = 1000;

const MIN_UNITS_PER_EM = 16;

const MAX_UNITS_PER_EM = 16_384;

const BYTE_COUNT = 256;

const MAX_LINEAR_TERM = 4;

const IDENTITY_TOLERANCE = 1e-3;

const EMPTY_BYTES = new Uint8Array(0);

type RawEntry = {
  readonly ciphertext: Uint8Array;
  readonly index?: number;
  readonly name?: string;
  readonly array?: number;
};

type ParseState = {
  encodingNames: (string | undefined)[];
  hasEncoding: boolean;
  inEncoding: boolean;
  matrix: number[];
  collectingMatrix: boolean;
  lenIV: number;
  mode: 'none' | 'subrs' | 'charstrings' | 'other';
  lastName: string | undefined;
  lastNumber: number | undefined;
  previousNumber: number | undefined;
  readonly rawSubrs: RawEntry[];
  subrArray: number;
  readonly rawCharStrings: RawEntry[];
  totalCipherBytes: number;
  readonly recent: Token[];
};

function addCipherBytes(state: ParseState, length: number): void {
  state.totalCipherBytes += length;
  if (state.totalCipherBytes > MAX_PROGRAM_BYTES) {
    throw new FontError('Los datos cifrados del programa Type 1 superan el tamaño máximo');
  }
}

function recordEncodingPut(state: ParseState): void {
  const recent = state.recent;
  const length = recent.length;
  if (length < 3) return;
  const dup = recent[length - 3];
  const codeToken = recent[length - 2];
  const nameToken = recent[length - 1];
  if (
    dup?.kind !== 'word' ||
    dup.value !== 'dup' ||
    codeToken?.kind !== 'word' ||
    nameToken?.kind !== 'name'
  ) {
    return;
  }
  const code = parseInteger(codeToken.value);
  if (code === undefined || code < 0 || code >= BYTE_COUNT) return;
  state.encodingNames[code] = nameToken.value;
  state.hasEncoding = true;
}

function handleToken(state: ParseState, token: Token): void {
  if (token.kind === 'name') {
    state.lastName = token.value;
    if (token.value === 'Encoding') {
      state.inEncoding = true;
    } else if (token.value === 'FontMatrix') {
      state.collectingMatrix = true;
      state.matrix = [];
    } else if (token.value === 'lenIV') {
      state.lenIV = Number.NaN;
    } else if (token.value === 'Subrs') {
      state.mode = 'subrs';
      state.subrArray++;
      state.inEncoding = false;
    } else if (token.value === 'CharStrings') {
      state.mode = 'charstrings';
      state.inEncoding = false;
    } else if (token.value === 'OtherSubrs') {
      state.mode = 'other';
      state.inEncoding = false;
    }
  } else if (token.kind === 'word') {
    const integer = parseInteger(token.value);
    if (integer !== undefined) {
      state.previousNumber = state.lastNumber;
      state.lastNumber = integer;
      if (state.collectingMatrix) {
        state.matrix.push(integer);
        if (state.matrix.length >= 6) state.collectingMatrix = false;
      }
      if (Number.isNaN(state.lenIV)) state.lenIV = integer;
    } else {
      const real = parseReal(token.value);
      if (real !== undefined && state.collectingMatrix) {
        state.matrix.push(real);
        if (state.matrix.length >= 6) state.collectingMatrix = false;
      }
      if (state.inEncoding && token.value === 'StandardEncoding') {
        state.hasEncoding = false;
        state.encodingNames = new Array<string | undefined>(BYTE_COUNT).fill(undefined);
      }
      if (state.inEncoding && token.value === 'put') recordEncodingPut(state);
    }
    if (token.value === 'readonly' || token.value === 'def') {
      state.inEncoding = false;
    }
  } else if (token.value === ']' && state.collectingMatrix) {
    state.collectingMatrix = false;
  }
  state.recent.push(token);
  if (state.recent.length > 4) state.recent.shift();
}

function parsePostScript(bytes: Uint8Array, limit: number, state: ParseState): void {
  let position = 0;
  while (position < limit) {
    const { token, next } = nextToken(bytes, position, limit);
    if (token === undefined) break;
    position = next;
    if (
      token.kind === 'word' &&
      token.value === 'closefile' &&
      state.recent.at(-1)?.value === 'currentfile'
    )
      break;
    if (token.kind === 'word' && (token.value === 'RD' || token.value === '-|')) {
      const length = state.lastNumber;
      if (length === undefined || length < 0 || length > MAX_CHARSTRING_BYTES) {
        throw new FontError(`Longitud de charstring Type 1 inválida: ${length}`);
      }
      const dataStart = skipOneWhitespace(bytes, position);
      if (dataStart + length > limit) {
        throw new FontError('Charstring Type 1 truncada en el programa incrustado');
      }
      const ciphertext = bytes.subarray(dataStart, dataStart + length);
      position = dataStart + length;
      addCipherBytes(state, length);
      if (state.mode === 'subrs') {
        const index = state.previousNumber;
        if (index === undefined || index < 0 || index >= MAX_SUBRS) {
          throw new FontError(`Índice de subrutina Type 1 inválido: ${index}`);
        }
        if (state.rawSubrs.length >= MAX_SUBRS)
          throw new FontError('Demasiadas subrutinas en la fuente Type 1');
        state.rawSubrs.push({ ciphertext, index, array: state.subrArray });
      } else if (state.mode === 'charstrings') {
        const name = state.lastName;
        if (name === '') continue;
        if (name === undefined) {
          throw new FontError('Charstring Type 1 sin nombre de glifo');
        }
        if (state.rawCharStrings.length >= MAX_GLYPHS)
          throw new FontError('La fuente Type 1 tiene demasiados glifos');
        state.rawCharStrings.push({ ciphertext, name });
      }
      continue;
    }
    handleToken(state, token);
  }
}

function declaredUnitsPerEm(matrix: readonly number[]): number | undefined {
  if (matrix.length < 6) return undefined;
  const scale = matrix[0] ?? 0;
  if (!Number.isFinite(scale) || scale === 0) return undefined;
  const units = Math.round(1 / Math.abs(scale));
  if (units < MIN_UNITS_PER_EM || units > MAX_UNITS_PER_EM) return undefined;
  return units;
}

function parseTransform(matrix: readonly number[], unitsPerEm: number): FontTransform | undefined {
  const [a, b, c, d, e, f] = matrix.map((value) => value * unitsPerEm);
  if (a === undefined || b === undefined || c === undefined) return undefined;
  if (d === undefined || e === undefined || f === undefined) return undefined;
  const linear = [a, b, c, d];
  if (!linear.every((value) => Math.abs(value) <= MAX_LINEAR_TERM)) return undefined;
  if (!(Math.abs(e) <= unitsPerEm && Math.abs(f) <= unitsPerEm)) return undefined;
  if (!(Math.abs(a * d - b * c) > IDENTITY_TOLERANCE)) return undefined;
  const identity = [1, 0, 0, 1, 0, 0];
  const unchanged = [a, b, c, d, e, f].every(
    (value, index) => Math.abs(value - (identity[index] ?? 0)) <= IDENTITY_TOLERANCE,
  );
  return unchanged ? undefined : [a, b, c, d, e, f];
}

export function readType1Program(input: Uint8Array): Type1Program {
  if (input.length > MAX_PROGRAM_BYTES) {
    throw new FontError('El programa Type 1 supera el tamaño máximo');
  }
  const bytes = unwrapPfb(input);
  const eexecPosition = findEexec(bytes);
  let dataStart = eexecPosition + 5;
  dataStart = skipOneWhitespace(bytes, dataStart);
  if (dataStart >= bytes.length) throw new FontError('La fuente Type 1 no tiene datos tras eexec');
  const encrypted = decodeEexecData(bytes, dataStart);
  if (encrypted.length > MAX_PROGRAM_BYTES)
    throw new FontError('Sección eexec Type 1 demasiado grande');
  const decrypted = decryptCipher(encrypted, EEXEC_KEY).subarray(RANDOM_PREFIX_LENGTH);
  const state: ParseState = {
    encodingNames: new Array<string | undefined>(BYTE_COUNT).fill(undefined),
    hasEncoding: false,
    inEncoding: false,
    matrix: [],
    collectingMatrix: false,
    lenIV: DEFAULT_LEN_IV,
    mode: 'none',
    lastName: undefined,
    lastNumber: undefined,
    previousNumber: undefined,
    rawSubrs: [],
    subrArray: 0,
    rawCharStrings: [],
    totalCipherBytes: 0,
    recent: [],
  };
  parsePostScript(bytes, eexecPosition, state);
  parsePostScript(decrypted, decrypted.length, state);
  const lenIV = Number.isNaN(state.lenIV) ? DEFAULT_LEN_IV : state.lenIV;
  if (!Number.isInteger(lenIV) || lenIV < -1 || lenIV > MAX_LEN_IV) {
    throw new FontError(`lenIV Type 1 fuera de rango: ${lenIV}`);
  }
  const maxSubrIndex = state.rawSubrs.reduce(
    (max, entry) => (entry.index !== undefined && entry.index > max ? entry.index : max),
    -1,
  );
  if (maxSubrIndex >= MAX_SUBRS) throw new FontError('Demasiadas subrutinas en la fuente Type 1');
  if (state.rawCharStrings.length === 0) {
    throw new FontError('La fuente Type 1 no contiene CharStrings');
  }
  const subrs: Uint8Array[] = Array.from({ length: maxSubrIndex + 1 }, () => EMPTY_BYTES);
  const definedIn: (number | undefined)[] = [];
  for (const entry of state.rawSubrs) {
    if (entry.index === undefined) continue;
    definedIn[entry.index] ??= entry.array;
    if (definedIn[entry.index] !== entry.array) continue;
    subrs[entry.index] = decryptCharstring(entry.ciphertext, lenIV);
  }
  const glyphNames: string[] = [];
  const glyphByName = new Map<string, number>();
  const charStrings: Uint8Array[] = [];
  const orderedEntries = [...state.rawCharStrings];
  orderedEntries.sort((left, right) => {
    if (left.name === '.notdef') return -1;
    if (right.name === '.notdef') return 1;
    return 0;
  });
  for (const entry of orderedEntries) {
    const name = entry.name ?? '';
    if (glyphByName.has(name)) continue;
    const glyph = glyphNames.length;
    glyphNames.push(name);
    glyphByName.set(name, glyph);
    charStrings.push(decryptCharstring(entry.ciphertext, lenIV));
  }
  const standard = baseEncoding('StandardEncoding');
  const encodingNames = state.hasEncoding
    ? state.encodingNames
    : Array.from({ length: BYTE_COUNT }, (_, code) => standard[code]);
  const codeToGlyph = new Int32Array(BYTE_COUNT);
  for (let code = 0; code < BYTE_COUNT; code++) {
    const name = encodingNames[code];
    if (name === undefined) continue;
    const glyph = glyphByName.get(name);
    if (glyph !== undefined) codeToGlyph[code] = glyph;
  }
  const declared = declaredUnitsPerEm(state.matrix);
  const unitsPerEm = declared ?? DEFAULT_UNITS_PER_EM;

  return {
    subrs,
    glyphNames,
    glyphByName,
    charStrings,
    encodingNames,
    codeToGlyph,
    unitsPerEm,
    transform: declared === undefined ? undefined : parseTransform(state.matrix, declared),
  };
}
