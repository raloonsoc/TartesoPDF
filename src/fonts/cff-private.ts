import {
  type CffDict,
  dictNumber,
  dictOperands,
  parseDict,
  parseIndex,
  tolerate,
} from './cff-index.ts';
import { FontError } from './font-error.ts';

const TOP_PRIVATE = 18;
const PRIVATE_SUBRS = 19;
const PRIVATE_DEFAULT_WIDTH = 20;
const PRIVATE_NOMINAL_WIDTH = 21;

export type CffFontDict = {
  readonly localSubrs: readonly Uint8Array[];
  readonly defaultWidthX: number;
  readonly nominalWidthX: number;
};

export type PrivateReader = (top: CffDict) => CffFontDict;

export const DEFAULT_FONT_DICT: CffFontDict = {
  defaultWidthX: 0,
  nominalWidthX: 0,
  localSubrs: [],
};

function readLocalSubrs(
  bytes: Uint8Array,
  offset: number,
  subrsOffset: number | undefined,
  damage: string[],
  subrs: Map<number, readonly Uint8Array[]>,
): readonly Uint8Array[] {
  if (subrsOffset === undefined) return [];
  const known = subrs.get(offset + subrsOffset);
  if (known !== undefined) return known;
  const entries = tolerate<readonly Uint8Array[]>(
    damage,
    () => {
      if (!Number.isInteger(subrsOffset) || subrsOffset < 0) {
        throw new FontError('La entrada Subrs de la Private DICT CFF no es válida');
      }
      return parseIndex(bytes, offset + subrsOffset, damage, true).entries;
    },
    () => [],
  );
  subrs.set(offset + subrsOffset, entries);
  return entries;
}

function readPrivate(
  bytes: Uint8Array,
  top: CffDict,
  damage: string[],
  subrs: Map<number, readonly Uint8Array[]>,
  dicts: Map<string, CffFontDict>,
): CffFontDict {
  const privateOperands = dictOperands(top, TOP_PRIVATE);
  if (privateOperands === undefined) return DEFAULT_FONT_DICT;
  const size = privateOperands[privateOperands.length - 2];
  const offset = privateOperands[privateOperands.length - 1];
  if (
    size === undefined ||
    offset === undefined ||
    !Number.isInteger(size) ||
    !Number.isInteger(offset) ||
    size < 0 ||
    offset < 0 ||
    offset > bytes.length
  ) {
    damage.push('La entrada Private del Dict CFF no es válida');
    return DEFAULT_FONT_DICT;
  }
  if (offset + size > bytes.length) damage.push('La Private DICT CFF está truncada');
  if (size === 0) return DEFAULT_FONT_DICT;
  const key = `${offset}:${size}`;
  const known = dicts.get(key);
  if (known !== undefined) return known;
  const privateDict = parseDict(bytes.subarray(offset, offset + size), damage);
  const font = {
    defaultWidthX: dictNumber(privateDict, PRIVATE_DEFAULT_WIDTH) ?? 0,
    nominalWidthX: dictNumber(privateDict, PRIVATE_NOMINAL_WIDTH) ?? 0,
    localSubrs: readLocalSubrs(
      bytes,
      offset,
      dictNumber(privateDict, PRIVATE_SUBRS),
      damage,
      subrs,
    ),
  };
  dicts.set(key, font);
  return font;
}

export function createPrivateReader(bytes: Uint8Array, damage: string[]): PrivateReader {
  const subrs = new Map<number, readonly Uint8Array[]>();
  const dicts = new Map<string, CffFontDict>();
  return (top) => readPrivate(bytes, top, damage, subrs, dicts);
}
