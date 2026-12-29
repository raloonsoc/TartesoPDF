import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import { openDocumentEncryption } from '../src/cos/encryption.ts';
import { FileBytes } from '../src/cos/file-bytes.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../src/cos/objects.ts';
import { PdfError, PdfUnrecoverableError } from '../src/cos/pdf-error.ts';
import { MAX_DECODED_STREAM_BYTES } from '../src/cos/stream-data.ts';
import { readXref } from '../src/cos/xref.ts';
import { MAX_FILTERS } from '../src/cos/stream-decoder.ts';
import {
  buildClassicEncryptedPdf,
  createSecurityFixture,
  type EncryptedObjectFixture,
  type SecurityFamily,
  type SecurityFixture,
} from './encryption-fixtures.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CONTENT = 'BT /F1 12 Tf 10 20 Td (hola) Tj ET';

const FAMILIES: readonly SecurityFamily[] = ['r2', 'r3', 'r4-rc4', 'r4-aes', 'r5', 'r6'];

function reference(objectNumber: number, generation = 0) {
  return { kind: 'reference' as const, objectNumber, generation };
}

function resolveStream(document: CosDocument, number: number): PdfStream {
  const value = document.resolve(reference(number));
  if (typeof value === 'object' && value !== null && value.kind === 'stream') return value;
  throw new Error('Se esperaba un stream para la prueba');
}

function resolveDictionary(document: CosDocument, number: number): PdfDictionary {
  const value = document.resolve(reference(number));
  if (typeof value === 'object' && value !== null && value.kind === 'dictionary') return value;
  throw new Error('Se esperaba un diccionario para la prueba');
}

function resolveString(document: CosDocument, number: number, key: string): string {
  const value = resolveDictionary(document, number).entries.get(key);
  if (typeof value === 'object' && value !== null && value.kind === 'string') {
    return decoder.decode(value.bytes);
  }
  throw new Error(`Se esperaba una cadena en /${key}`);
}

function sampleObjects(security: SecurityFixture): Map<number, EncryptedObjectFixture> {
  return new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [4, { dictionary: '/Filter /FlateDecode', data: deflateSync(encoder.encode(CONTENT)) }],
    [5, `<< /Title ${security.string('Título', 5)} >>`],
  ]);
}

function streamObjects(): Map<number, EncryptedObjectFixture> {
  return new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [4, { dictionary: '', data: encoder.encode(CONTENT) }],
  ]);
}

function withDictionary(security: SecurityFixture, encryptDictionary: string): SecurityFixture {
  return { ...security, encryptDictionary };
}

function hexEntry(dictionary: string, key: string): string {
  const match = new RegExp(`/${key} <([0-9a-fA-F]*)>`).exec(dictionary);
  if (match?.[1] === undefined) throw new Error(`Falta /${key} hexadecimal en la prueba`);
  return match[1];
}

function replaceHexEntry(dictionary: string, key: string, value: string): string {
  return dictionary.replace(new RegExp(`/${key} <[^>]*>`), `/${key} <${value}>`);
}

function replaceCfWithReference(dictionary: string, target: string): string {
  const start = dictionary.indexOf('/CF <<');
  const end = dictionary.indexOf('>> >>', start);
  if (start < 0 || end < 0) throw new Error('No se encontró /CF directo en la prueba');
  return `${dictionary.slice(0, start)}/CF ${target}${dictionary.slice(end + 5)}`;
}

function assertSampleOpens(document: CosDocument): void {
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(CONTENT);
  expect(resolveString(document, 5, 'Title')).toBe('Título');
}

test.each(['r5', 'r6'] as const)(
  'acepta /U y /O de 127 bytes con 79 bytes finales a cero en %s',
  (family) => {
    const security = createSecurityFixture({ family, modernHashLength: 127 });
    const document = CosDocument.open(buildClassicEncryptedPdf(security, sampleObjects(security)));
    assertSampleOpens(document);
  },
);

test('rechaza longitudes y relleno inválidos en /U y /O modernos sin truncarlos', () => {
  const security = createSecurityFixture({ family: 'r6', modernHashLength: 127 });
  const userHex = hexEntry(security.encryptDictionary, 'U');
  const ownerHex = hexEntry(security.encryptDictionary, 'O');

  const badPadding = `${userHex.slice(0, -2)}01`;
  const badPaddingDoc = withDictionary(
    security,
    replaceHexEntry(security.encryptDictionary, 'U', badPadding),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(badPaddingDoc, sampleObjects(security))),
  ).toThrow(/\/U/);

  const badOwnerPadding = `${ownerHex.slice(0, -2)}01`;
  const badOwnerDoc = withDictionary(
    security,
    replaceHexEntry(security.encryptDictionary, 'O', badOwnerPadding),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(badOwnerDoc, sampleObjects(security))),
  ).toThrow(/\/O/);

  const arbitraryLength = `${userHex.slice(0, 96)}00`;
  const arbitraryLengthDoc = withDictionary(
    security,
    replaceHexEntry(security.encryptDictionary, 'U', arbitraryLength),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(arbitraryLengthDoc, sampleObjects(security))),
  ).toThrow(/\/U/);
});

test.each(FAMILIES)('acepta /Encrypt como diccionario directo en %s', (family) => {
  const security = createSecurityFixture({ family });
  const bytes = buildClassicEncryptedPdf(security, sampleObjects(security), '', {
    directEncryptDictionary: true,
  });
  assertSampleOpens(CosDocument.open(bytes));
});

test('resuelve /CF y /StdCF indirectos en el diccionario de cifrado', () => {
  const base = createSecurityFixture({ family: 'r4-aes' });
  const security = withDictionary(base, replaceCfWithReference(base.encryptDictionary, '901 0 R'));
  const objects = sampleObjects(security);
  objects.set(901, '<< /StdCF 902 0 R >>');
  objects.set(902, '<< /Type /CryptFilter /CFM /AESV2 /Length 16 /AuthEvent /DocOpen >>');
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  assertSampleOpens(document);
});

test('detecta ciclos al resolver referencias del diccionario de cifrado', () => {
  const base = createSecurityFixture({ family: 'r4-aes' });
  const security = withDictionary(base, replaceCfWithReference(base.encryptDictionary, '901 0 R'));
  const objects = sampleObjects(security);
  objects.set(901, '901 0 R');
  objects.set(902, '<< /Type /CryptFilter /CFM /AESV2 /Length 16 /AuthEvent /DocOpen >>');
  expect(() => CosDocument.open(buildClassicEncryptedPdf(security, objects))).toThrow(
    /Ciclo en las referencias/,
  );
});

test('limita las referencias encadenadas del diccionario de cifrado', () => {
  const base = createSecurityFixture({ family: 'r4-aes' });
  const security = withDictionary(base, replaceCfWithReference(base.encryptDictionary, '1000 0 R'));
  const objects = sampleObjects(security);
  objects.set(902, '<< /Type /CryptFilter /CFM /AESV2 /Length 16 /AuthEvent /DocOpen >>');
  for (let index = 0; index < 70; index += 1) {
    objects.set(1000 + index, `${1001 + index} 0 R`);
  }
  objects.set(1070, '<< /StdCF 902 0 R >>');
  expect(() => CosDocument.open(buildClassicEncryptedPdf(security, objects))).toThrow(
    /Tope de referencias/,
  );
});

test('rechaza referencias con generación o entrada xref inválida', () => {
  const base = createSecurityFixture({ family: 'r4-aes' });
  const security = withDictionary(base, replaceCfWithReference(base.encryptDictionary, '901 1 R'));
  const objects = sampleObjects(security);
  objects.set(901, '<< /StdCF 902 0 R >>');
  objects.set(902, '<< /Type /CryptFilter /CFM /AESV2 /Length 16 /AuthEvent /DocOpen >>');
  expect(() => CosDocument.open(buildClassicEncryptedPdf(security, objects))).toThrow(/referencia/);
});

test.each([
  ['r5', 'magic'],
  ['r5', 'permissions'],
  ['r5', 'metadata'],
  ['r5', 'upperBits'],
  ['r6', 'magic'],
  ['r6', 'permissions'],
  ['r6', 'metadata'],
  ['r6', 'upperBits'],
] as const)('rechaza /Perms incoherente en %s (%s)', (family, corruption) => {
  const security = createSecurityFixture({ family, corruptPerms: corruption });
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(security, sampleObjects(security))),
  ).toThrow(/\/Perms/);
});

test('rechaza /Perms ausente, manipulado o incoherente con /P y EncryptMetadata', () => {
  const security = createSecurityFixture({ family: 'r6' });
  const noPerms = withDictionary(
    security,
    security.encryptDictionary.replace(/\/Perms <[^>]*>/, ''),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(noPerms, sampleObjects(security))),
  ).toThrow(/\/Perms/);

  const zeroPerms = withDictionary(
    security,
    security.encryptDictionary.replace(/\/Perms <[^>]*>/, `/Perms <${'00'.repeat(16)}>`),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(zeroPerms, sampleObjects(security))),
  ).toThrow(/\/Perms/);

  const wrongPermissions = withDictionary(
    security,
    security.encryptDictionary.replace('/P -3904', '/P -3900'),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(wrongPermissions, sampleObjects(security))),
  ).toThrow(/\/Perms/);

  const metadataSecurity = createSecurityFixture({ family: 'r6', encryptMetadata: false });
  const wrongMetadata = withDictionary(
    metadataSecurity,
    metadataSecurity.encryptDictionary.replace('/EncryptMetadata false', '/EncryptMetadata true'),
  );
  expect(() =>
    CosDocument.open(buildClassicEncryptedPdf(wrongMetadata, sampleObjects(metadataSecurity))),
  ).toThrow(/\/Perms/);
});

test('rechaza /Crypt si no es el primer filtro del stream', () => {
  const security = createSecurityFixture({
    family: 'r4-aes',
    streamFilter: 'Identity',
    stringFilter: 'Identity',
  });
  const objects = streamObjects();
  objects.set(4, {
    dictionary: '/Filter [/FlateDecode /Crypt] /DecodeParms [null << /Name /StdCF >>]',
    data: Uint8Array.of(1, 2, 3),
    plaintext: true,
  });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  const stream = resolveStream(document, 4);
  expect(() => document.readStream(stream)).toThrow(/primero/);
});

test('rechaza dos filtros /Crypt en el mismo stream', () => {
  const security = createSecurityFixture({
    family: 'r4-aes',
    streamFilter: 'Identity',
    stringFilter: 'Identity',
  });
  const objects = streamObjects();
  objects.set(4, {
    dictionary: '/Filter [/Crypt /Crypt] /DecodeParms [<< /Name /StdCF >> << /Name /StdCF >>]',
    data: Uint8Array.of(1, 2, 3),
    plaintext: true,
  });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  const stream = resolveStream(document, 4);
  expect(() => document.readStream(stream)).toThrow(/más de un filtro \/Crypt/);
});

test('rechaza un stream con más de MAX_FILTERS filtros antes de recorrerlos', () => {
  const security = createSecurityFixture({
    family: 'r4-aes',
    streamFilter: 'Identity',
    stringFilter: 'Identity',
  });
  const objects = streamObjects();
  const filters = Array.from({ length: MAX_FILTERS + 1 }, () => '/FlateDecode').join(' ');
  objects.set(4, {
    dictionary: `/Filter [${filters}]`,
    data: Uint8Array.of(1, 2, 3),
    plaintext: true,
  });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  const stream = resolveStream(document, 4);
  expect(() => document.readStream(stream)).toThrow(PdfUnrecoverableError);
  expect(() => document.readStream(stream)).toThrow(/Tope de filtros por stream/);
});

test('rechaza descifrar un stream por encima del tope antes de copiarlo', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const bytes = buildClassicEncryptedPdf(security, sampleObjects(security));
  const file = FileBytes.whole(bytes);
  const { entries, trailer } = readXref(file);
  const opened = openDocumentEncryption(file, entries, trailer);
  if (opened === undefined) throw new Error('Se esperaba cifrado en la prueba');
  const dictionary: PdfDictionary = {
    kind: 'dictionary',
    entries: new Map<string, PdfObject>([['Filter', { kind: 'name', value: 'FlateDecode' }]]),
  };
  const oversized = new Uint8Array(MAX_DECODED_STREAM_BYTES + 33);
  expect(() =>
    opened.handler.decryptStream(dictionary, oversized, 4, 0, (object) => object),
  ).toThrow(PdfUnrecoverableError);
  expect(() =>
    opened.handler.decryptStream(dictionary, oversized, 4, 0, (object) => object),
  ).toThrow(new RegExp(`El stream supera el tope de ${MAX_DECODED_STREAM_BYTES} bytes`));
});

test('la reconstrucción pide la contraseña sin mojibake', () => {
  const security = createSecurityFixture({ family: 'r4-aes', userPassword: 'clave' });
  const bytes = buildClassicEncryptedPdf(security, sampleObjects(security));
  const text = decoder.decode(bytes);
  const cut = text.lastIndexOf('startxref');
  expect(cut).toBeGreaterThan(0);
  expect(() => CosDocument.open(encoder.encode(text.slice(0, cut)))).toThrow(
    'El documento cifrado requiere una contraseña de usuario',
  );
});

test('sin /CFM el filtro criptográfico se interpreta como /None', () => {
  const base = createSecurityFixture({ family: 'r4-aes' });
  const dictionary = base.encryptDictionary.replace('/CFM /AESV2 /Length 16 ', '/Length 16 ');
  const security = withDictionary(base, dictionary);
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [4, { dictionary: '', data: encoder.encode('texto en claro'), plaintext: true }],
    [5, '<< /Title (cadena en claro) >>'],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe('texto en claro');
  expect(resolveString(document, 5, 'Title')).toBe('cadena en claro');
});

test('en R3 /EncryptMetadata false no exime del cifrado a los metadatos', () => {
  const base = createSecurityFixture({ family: 'r3' });
  const security = withDictionary(
    base,
    base.encryptDictionary.replace(' /P -3904', ' /P -3904 /EncryptMetadata false'),
  );
  const metadata = encoder.encode('<xmp>metadatos cifrados</xmp>');
  const objects = sampleObjects(security);
  objects.set(7, { dictionary: '/Type /Metadata /Subtype /XML', data: metadata });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(decoder.decode(document.readStream(resolveStream(document, 7)))).toBe(
    '<xmp>metadatos cifrados</xmp>',
  );
});

test.each([
  ['O', 'r5'],
  ['OE', 'r5'],
  ['O', 'r6'],
  ['OE', 'r6'],
] as const)('exige /%s en R5/R6 (%s)', (key, family) => {
  const security = createSecurityFixture({ family });
  const dictionary = security.encryptDictionary.replace(new RegExp(`/${key} <[^>]*>`), '');
  expect(() =>
    CosDocument.open(
      buildClassicEncryptedPdf(withDictionary(security, dictionary), sampleObjects(security)),
    ),
  ).toThrow(new RegExp(`/${key}`));
});

test('resolver un stream AES averiado no falla hasta leerlo y aísla el error', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [4, { dictionary: '', data: Uint8Array.of(1, 2, 3), plaintext: true }],
    [5, `<< /Title ${security.string('vivo', 5)} >>`],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  const stream = resolveStream(document, 4);
  expect(() => document.readStream(stream)).toThrow(PdfError);
  expect(resolveString(document, 5, 'Title')).toBe('vivo');
  expect(resolveDictionary(document, 3).kind).toBe('dictionary');
});
