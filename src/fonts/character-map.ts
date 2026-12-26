import {
  type CodespaceRange,
  type ParsedCharacterMap,
  parseCharacterMapSource,
} from './character-map-parser.ts';
import {
  buildRangeIndex,
  lookupRangeIndex,
  overlapsRangeIndex,
  type RangeIndex,
} from './range-index.ts';

const MAX_CMAP_CODE_LENGTH = 4;
const BYTES_PER_CODE_KEY = 0x1_0000_0000;

export type DecodedCmapCode = {
  code: number;
  length: number;
};

export type CharacterMap = {
  readonly name: string | undefined;
  readonly wMode: boolean;
  decode(bytes: Uint8Array, offset: number, end: number, out: DecodedCmapCode): boolean;
  cidFor(code: number, length: number): number | undefined;
};

type LocalCharEntry = {
  readonly cid: number;
  readonly order: number;
};

type RangeEntry = {
  readonly length: number;
  readonly start: number;
  readonly end: number;
  readonly cidStart: number;
  readonly order: number;
};

type CodespaceEntry = {
  readonly start: number;
  readonly end: number;
  readonly order: number;
};

type InternalMap = {
  readonly codespaces: readonly CodespaceRange[];
};

const internals = new WeakMap<CharacterMap, InternalMap>();

function readBigEndian(bytes: Uint8Array, start: number, length: number): number {
  let value = 0;
  for (let index = 0; index < length; index++) {
    value = value * 256 + (bytes[start + index] ?? 0);
  }
  return value;
}

function keyFor(length: number, code: number): number {
  return length * BYTES_PER_CODE_KEY + code;
}

export function buildCharacterMap(
  definition: ParsedCharacterMap,
  base?: CharacterMap,
): CharacterMap {
  const baseInternal = base === undefined ? undefined : internals.get(base);
  const codespaces = [...(baseInternal?.codespaces ?? []), ...definition.codespaces];
  if (codespaces.length === 0) {
    const lengths = new Set<number>();
    for (const entry of definition.cidChars) lengths.add(entry.length);
    for (const entry of definition.cidRanges) lengths.add(entry.length);
    if (lengths.size === 0) lengths.add(2);
    for (const length of [...lengths].sort((a, b) => a - b)) {
      codespaces.push({ length, low: 0, high: 256 ** length - 1 });
    }
  }
  const codespaceGroups: (CodespaceEntry[] | undefined)[] = new Array(MAX_CMAP_CODE_LENGTH + 1);
  for (let index = 0; index < codespaces.length; index++) {
    const range = codespaces[index];
    if (range === undefined || range.length > MAX_CMAP_CODE_LENGTH) continue;
    let group = codespaceGroups[range.length];
    if (group === undefined) {
      group = [];
      codespaceGroups[range.length] = group;
    }
    group.push({ start: range.low, end: range.high, order: index });
  }
  const codespaceIndexes: (RangeIndex<CodespaceEntry> | undefined)[] = new Array(
    MAX_CMAP_CODE_LENGTH + 1,
  );
  for (let length = 1; length <= MAX_CMAP_CODE_LENGTH; length++) {
    const group = codespaceGroups[length];
    if (group !== undefined) codespaceIndexes[length] = buildRangeIndex(group);
  }

  const chars = new Map<number, LocalCharEntry>();
  for (const entry of definition.cidChars) {
    chars.set(keyFor(entry.length, entry.code), { cid: entry.cid, order: entry.order });
  }

  const rangesByLength: (RangeEntry[] | undefined)[] = new Array(MAX_CMAP_CODE_LENGTH + 1);
  for (const entry of definition.cidRanges) {
    if (entry.length < 1 || entry.length > MAX_CMAP_CODE_LENGTH) continue;
    let group = rangesByLength[entry.length];
    if (group === undefined) {
      group = [];
      rangesByLength[entry.length] = group;
    }
    group.push({
      length: entry.length,
      start: entry.start,
      end: entry.end,
      cidStart: entry.cidStart,
      order: entry.order,
    });
  }
  const rangeIndexes: (RangeIndex<RangeEntry> | undefined)[] = new Array(MAX_CMAP_CODE_LENGTH + 1);
  for (let length = 1; length <= MAX_CMAP_CODE_LENGTH; length++) {
    const group = rangesByLength[length];
    if (group !== undefined) rangeIndexes[length] = buildRangeIndex(group);
  }

  const findLocalRange = (length: number, value: number): RangeEntry | undefined => {
    const index = rangeIndexes[length];
    return index === undefined ? undefined : lookupRangeIndex(index, value);
  };

  const wMode = definition.wMode !== undefined ? definition.wMode !== 0 : (base?.wMode ?? false);
  const map: CharacterMap = {
    name: definition.name ?? base?.name,
    wMode,
    decode(bytes, offset, end, out): boolean {
      if (!Number.isInteger(offset) || !Number.isInteger(end)) return false;
      if (offset < 0 || offset >= end || end > bytes.length) return false;
      const remaining = end - offset;
      const maxLength = Math.min(MAX_CMAP_CODE_LENGTH, remaining);
      for (let length = 1; length <= maxLength; length++) {
        const index = codespaceIndexes[length];
        if (index === undefined) continue;
        const value = readBigEndian(bytes, offset, length);
        if (lookupRangeIndex(index, value) !== undefined) {
          out.code = value;
          out.length = length;
          return true;
        }
      }
      if (remaining < MAX_CMAP_CODE_LENGTH) {
        const prefixValue = readBigEndian(bytes, offset, remaining);
        for (let length = remaining + 1; length <= MAX_CMAP_CODE_LENGTH; length++) {
          const index = codespaceIndexes[length];
          if (index === undefined) continue;
          const shift = 256 ** (length - remaining);
          const low = prefixValue * shift;
          const high = low + shift - 1;
          if (overlapsRangeIndex(index, low, high)) return false;
        }
      }
      out.code = bytes[offset] ?? 0;
      out.length = 1;
      return true;
    },
    cidFor(code, length): number | undefined {
      if (
        !Number.isInteger(length) ||
        length < 1 ||
        length > MAX_CMAP_CODE_LENGTH ||
        !Number.isInteger(code) ||
        code < 0 ||
        code >= 256 ** length
      ) {
        return undefined;
      }
      const localChar = chars.get(keyFor(length, code));
      const localRange = findLocalRange(length, code);
      if (localChar !== undefined || localRange !== undefined) {
        const charOrder = localChar?.order ?? -1;
        const rangeOrder = localRange?.order ?? -1;
        if (localChar !== undefined && charOrder >= rangeOrder) return localChar.cid;
        if (localRange !== undefined) return localRange.cidStart + (code - localRange.start);
      }
      return base?.cidFor(code, length);
    },
  };
  internals.set(map, { codespaces });
  return map;
}

export type ParseCharacterMapOptions = {
  readonly resolveUseCmap?: (name: string) => CharacterMap | undefined;
};

export function parseCharacterMap(
  bytes: Uint8Array,
  options: ParseCharacterMapOptions = {},
): { readonly map: CharacterMap; readonly error: string | undefined } {
  const definition = parseCharacterMapSource(bytes);
  let error = definition.error;
  let base: CharacterMap | undefined;
  if (definition.useCmapName !== undefined) {
    const resolved = options.resolveUseCmap?.(definition.useCmapName);
    if (resolved === undefined) {
      error ??= `No se encontró el CMap base /${definition.useCmapName}`;
    } else {
      base = resolved;
    }
  }
  return { map: buildCharacterMap(definition, base), error };
}
