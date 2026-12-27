const KNOWN_OPERATORS: readonly string[] = [
  'q',
  'Q',
  'cm',
  'w',
  'J',
  'j',
  'M',
  'd',
  'i',
  'ri',
  'gs',
  'm',
  'l',
  'c',
  'v',
  'y',
  'h',
  're',
  'S',
  's',
  'f',
  'F',
  'f*',
  'B',
  'B*',
  'b',
  'b*',
  'n',
  'W',
  'W*',
  'g',
  'G',
  'rg',
  'RG',
  'k',
  'K',
  'cs',
  'CS',
  'sc',
  'SC',
  'scn',
  'SCN',
  'BT',
  'ET',
  'Tf',
  'Td',
  'TD',
  'Tm',
  'T*',
  'Tj',
  'TJ',
  "'",
  '"',
  'Tc',
  'Tw',
  'Tz',
  'TL',
  'Ts',
  'Tr',
  'Do',
  'sh',
  'BMC',
  'BDC',
  'EMC',
  'MP',
  'DP',
  'BX',
  'EX',
  'd0',
  'd1',
  'BI',
  'ID',
  'EI',
];

const BYTE_BASE = 256;
const OPERATOR_KEYS = new Map<number, string>();
for (const name of KNOWN_OPERATORS) OPERATOR_KEYS.set(textKey(name), name);

export function isKnownOperator(name: string): boolean {
  return KNOWN_OPERATORS.includes(name);
}

export function canonicalOperatorName(
  bytes: Uint8Array,
  start: number,
  end: number,
): string | undefined {
  let key = end - start;
  for (let position = start; position < end; position += 1) {
    key = key * BYTE_BASE + (bytes[position] ?? 0);
  }
  return OPERATOR_KEYS.get(key);
}

function textKey(text: string): number {
  let key = text.length;
  for (let offset = 0; offset < text.length; offset += 1) {
    key = key * BYTE_BASE + text.charCodeAt(offset);
  }
  return key;
}
