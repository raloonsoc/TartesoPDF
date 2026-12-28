const PDF_DOC_LOW_START = 0x18;
const PDF_DOC_LOW = '˘ˇˆ˙˝˛˚˜';
const PDF_DOC_HIGH_START = 0x80;
const PDF_DOC_HIGH = '•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž';
const PDF_DOC_EURO_CODE = 0xa0;
const BOM_HIGH = 0xfe;
const BOM_LOW = 0xff;
const UTF8_BOM: readonly number[] = [0xef, 0xbb, 0xbf];

export function decodeTextString(bytes: Uint8Array): string {
  if (bytes[0] === BOM_HIGH && bytes[1] === BOM_LOW) return decodeWith('utf-16be', bytes);
  if (bytes[0] === BOM_LOW && bytes[1] === BOM_HIGH) return decodeWith('utf-16le', bytes);
  if (UTF8_BOM.every((byte, index) => bytes[index] === byte)) return decodeWith('utf-8', bytes);
  let text = '';
  for (const byte of bytes) text += pdfDocCharacter(byte);
  return text;
}

function decodeWith(encoding: 'utf-16be' | 'utf-16le' | 'utf-8', bytes: Uint8Array): string {
  if (encoding !== 'utf-16be') return new TextDecoder(encoding).decode(bytes);
  const swapped = new Uint8Array(bytes.length - (bytes.length % 2));
  for (let index = 0; index < swapped.length; index += 2) {
    swapped[index] = bytes[index + 1] ?? 0;
    swapped[index + 1] = bytes[index] ?? 0;
  }
  return new TextDecoder('utf-16le').decode(swapped);
}

function pdfDocCharacter(byte: number): string {
  if (byte === PDF_DOC_EURO_CODE) return '€';
  const low = PDF_DOC_LOW[byte - PDF_DOC_LOW_START];
  const high = PDF_DOC_HIGH[byte - PDF_DOC_HIGH_START];
  return low ?? high ?? String.fromCharCode(byte);
}

const BLANK_TEXT = /^[\s\p{Cc}\p{Cf}]*$/u;

export function isBlankText(text: string | undefined): boolean {
  return text !== undefined && BLANK_TEXT.test(text);
}
