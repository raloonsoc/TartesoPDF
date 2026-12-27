export type NativeWords<T> = readonly (readonly [T, readonly string[]])[];

const NATIVE_ENCODINGS = ['utf-8', 'gbk', 'shift_jis', 'big5', 'euc-kr'] as const;
const NON_ASCII = /[\u0080-\u00ff]/;
const MAX_NATIVE_NAME_LENGTH = 128;

export function matchNativeName<T>(name: string, table: NativeWords<T>): T | undefined {
  if (name.length > MAX_NATIVE_NAME_LENGTH || !NON_ASCII.test(name)) return undefined;
  const bytes = Uint8Array.from(name, (character) => character.charCodeAt(0));
  for (const encoding of NATIVE_ENCODINGS) {
    const text = new TextDecoder(encoding).decode(bytes);
    const found = table.find(([, words]) => words.some((word) => text.includes(word)));
    if (found !== undefined) return found[0];
  }
  return undefined;
}
