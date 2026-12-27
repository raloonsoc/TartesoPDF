import type { PdfDictionary, PdfObject } from './objects.ts';

export function decryptObjectStrings(
  value: PdfObject,
  decrypt: (bytes: Uint8Array) => Uint8Array,
): PdfObject {
  if (value === null || typeof value !== 'object') return value;
  switch (value.kind) {
    case 'string':
      return { kind: 'string', bytes: decrypt(value.bytes) };
    case 'array': {
      const items: PdfObject[] = [];
      for (const item of value.items) items.push(decryptObjectStrings(item, decrypt));
      return { kind: 'array', items };
    }
    case 'dictionary':
      return decryptDictionary(value, decrypt);
    case 'stream':
      return {
        kind: 'stream',
        dictionary: decryptDictionary(value.dictionary, decrypt),
        dataStart: value.dataStart,
      };
    default:
      return value;
  }
}

function decryptDictionary(
  dictionary: PdfDictionary,
  decrypt: (bytes: Uint8Array) => Uint8Array,
): PdfDictionary {
  const entries = new Map<string, PdfObject>();
  for (const [key, item] of dictionary.entries) {
    entries.set(key, decryptObjectStrings(item, decrypt));
  }
  return { kind: 'dictionary', entries };
}
