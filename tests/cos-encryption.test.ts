import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../src/cos/objects.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { openDocument } from '../src/render/open-document.ts';
import {
  buildClassicEncryptedPdf,
  buildCompressedEncryptedPdf,
  createSecurityFixture,
  type EncryptedObjectFixture,
  type SecurityFamily,
  type SecurityFixture,
} from './encryption-fixtures.ts';
import { readPages } from './page-list.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  SQUARE_GLYPH,
} from './text-fixtures.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const FAMILIES: readonly SecurityFamily[] = ['r2', 'r3', 'r4-rc4', 'r4-aes', 'r5', 'r6'];

const METADATA_FAMILIES: readonly SecurityFamily[] = ['r4-rc4', 'r4-aes', 'r5', 'r6'];

const CONTENT = 'BT /F1 12 Tf 10 20 Td (hola) Tj ET';

const TEXT_FONT: EmbeddedFontSpec = {
  name: 'EncryptedFont',
  glyphs: [EMPTY_GLYPH, SQUARE_GLYPH, BAR_GLYPH],
  advances: [500, 600, 300],
  cmaps: [
    {
      platform: 3,
      encoding: 1,
      format: 4,
      mappings: [
        [0x41, 1],
        [0x42, 2],
      ],
    },
  ],
  encoding: '/WinAnsiEncoding',
  firstChar: 0,
  lastChar: 255,
  defaultWidth: 500,
  widths: { 65: 500, 66: 300 },
};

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

function resolveStringBytes(document: CosDocument, number: number, key: string): Uint8Array {
  const value = resolveDictionary(document, number).entries.get(key);
  if (typeof value === 'object' && value !== null && value.kind === 'string') return value.bytes;
  throw new Error(`Se esperaba una cadena en /${key}`);
}

function resolveArrayString(document: CosDocument, number: number, key: string, index: number) {
  const value = resolveDictionary(document, number).entries.get(key);
  if (typeof value === 'object' && value !== null && value.kind === 'array') {
    const item: PdfObject | undefined = value.items[index];
    if (typeof item === 'object' && item !== null && item.kind === 'string') return item.bytes;
  }
  throw new Error(`Se esperaba una cadena en /${key}[${index}]`);
}

function sampleObjects(security: SecurityFixture): Map<number, EncryptedObjectFixture> {
  return new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [4, { dictionary: '/Filter /FlateDecode', data: deflateSync(encoder.encode(CONTENT)) }],
    [
      5,
      `<< /Title ${security.string('Título', 5)} /Nested [${security.string('uno', 5)} ${security.string('dos', 5)}] >>`,
    ],
  ]);
}

function rawEncryptionPdf(dictionary: string, trailerEntries?: string): Uint8Array {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
    [900, dictionary],
  ]);
  const trailer =
    trailerEntries === undefined
      ? '/Root 1 0 R /Encrypt 900 0 R /ID [<00112233445566778899aabbccddeeff><00112233445566778899aabbccddeeff>]'
      : trailerEntries;
  return buildClassicPdf(objects, trailer);
}

test.each(FAMILIES)('abre un documento cifrado %s con contraseña de usuario vacía', (family) => {
  const security = createSecurityFixture({ family });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, sampleObjects(security)));
  expect(readPages(document)).toHaveLength(1);
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(CONTENT);
  expect(decoder.decode(resolveStringBytes(document, 5, 'Title'))).toBe('Título');
  expect(decoder.decode(resolveArrayString(document, 5, 'Nested', 0))).toBe('uno');
  expect(decoder.decode(resolveArrayString(document, 5, 'Nested', 1))).toBe('dos');
});

test.each(FAMILIES)('extrae el texto de un documento cifrado %s', (family) => {
  const security = createSecurityFixture({ family });
  const bytes = buildTextPdf({
    fonts: [TEXT_FONT],
    content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
    finish: (objects) => buildClassicEncryptedPdf(security, objects),
  });
  const document = openDocument(bytes);
  expect(document.pageCount).toBe(1);
  expect(document.pageText(0).glyphs.map((item) => item.text)).toEqual(['A', 'B']);
});

test.each(FAMILIES)(
  'descifra los objetos comprimidos %s sin descifrar sus cadenas dos veces',
  (family) => {
    const security = createSecurityFixture({ family });
    const bytes = buildCompressedEncryptedPdf(
      security,
      new Map<number, EncryptedObjectFixture>([
        [1, '<< /Type /Catalog /Pages 2 0 R >>'],
        [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
        [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
        [
          4,
          { dictionary: '/Filter /FlateDecode', data: deflateSync(encoder.encode('comprimido')) },
        ],
        [5, '<< /Title (texto dentro de ObjStm) /Nested [(uno) (dos)] >>'],
      ]),
    );
    const document = CosDocument.open(bytes);
    expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe('comprimido');
    expect(decoder.decode(resolveStringBytes(document, 5, 'Title'))).toBe('texto dentro de ObjStm');
    expect(decoder.decode(resolveArrayString(document, 5, 'Nested', 1))).toBe('dos');
  },
);

test.each(FAMILIES)(
  'rechaza con un error claro un documento %s que requiere contraseña',
  (family) => {
    const security = createSecurityFixture({
      family,
      userPassword: 'secreta',
      ownerPassword: '',
    });
    const bytes = buildClassicEncryptedPdf(security, sampleObjects(security));
    expect(() => CosDocument.open(bytes)).toThrow(PdfError);
    expect(() => CosDocument.open(bytes)).toThrow(/contraseña/);
  },
);

test.each(METADATA_FAMILIES)(
  'abre sin contraseña un documento %s que solo cifra lo que lleva su propio filtro',
  (family) => {
    const security = createSecurityFixture({
      family,
      userPassword: 'secreta',
      streamFilter: 'Identity',
      stringFilter: 'Identity',
    });
    const objects = new Map(sampleObjects(security));
    objects.set(6, {
      dictionary: '/Filter [/Crypt] /DecodeParms [<< /Name /StdCF >>]',
      data: encoder.encode('adjunto'),
      cryptFilter: 'StdCF',
    });
    const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
    expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(CONTENT);
    expect(() => document.readStream(resolveStream(document, 6))).toThrow(/contraseña/);
  },
);

test.each(METADATA_FAMILIES)(
  'respeta EncryptMetadata false en %s sin dejar de descifrar el resto',
  (family) => {
    const security = createSecurityFixture({ family, encryptMetadata: false });
    const metadata = encoder.encode('<xmp>metadatos en claro</xmp>');
    const objects = sampleObjects(security);
    objects.set(7, {
      dictionary: '/Type /Metadata /Subtype /XML',
      data: metadata,
      plaintext: true,
    });
    const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
    expect(decoder.decode(document.readStream(resolveStream(document, 7)))).toBe(
      '<xmp>metadatos en claro</xmp>',
    );
    expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(CONTENT);
    expect(decoder.decode(resolveStringBytes(document, 5, 'Title'))).toBe('Título');
  },
);

test('respeta Identity en streams y descifra las cadenas con StrF', () => {
  const security = createSecurityFixture({
    family: 'r4-aes',
    streamFilter: 'Identity',
    stringFilter: 'StdCF',
  });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, sampleObjects(security)));
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(CONTENT);
  expect(decoder.decode(resolveStringBytes(document, 5, 'Title'))).toBe('Título');
});

test('respeta Identity en cadenas y descifra los streams con StmF', () => {
  const security = createSecurityFixture({
    family: 'r4-aes',
    streamFilter: 'StdCF',
    stringFilter: 'Identity',
  });
  const document = CosDocument.open(buildClassicEncryptedPdf(security, sampleObjects(security)));
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(CONTENT);
  expect(decoder.decode(resolveStringBytes(document, 5, 'Title'))).toBe('Título');
});

test('aplica el filtro /Crypt que indica el stream por encima de StmF', () => {
  const security = createSecurityFixture({
    family: 'r4-aes',
    streamFilter: 'Identity',
    stringFilter: 'Identity',
  });
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [
      4,
      {
        dictionary: '/Filter [/Crypt /FlateDecode] /DecodeParms [<< /Name /StdCF >> null]',
        data: deflateSync(encoder.encode('contenido con filtro criptográfico')),
        cryptFilter: 'StdCF',
      },
    ],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(
    'contenido con filtro criptográfico',
  );
});

test('un /Crypt sin /Name usa Identity y deja el stream sin descifrar', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [
      4,
      {
        dictionary: '/Filter [/Crypt]',
        data: encoder.encode('contenido sin cifrar'),
        plaintext: true,
      },
    ],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(decoder.decode(document.readStream(resolveStream(document, 4)))).toBe(
    'contenido sin cifrar',
  );
});

test('no acepta un manejador de seguridad distinto de Standard', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const dictionary = security.encryptDictionary.replace(
    '/Filter /Standard',
    '/Filter /Adobe.PubSec',
  );
  expect(() => CosDocument.open(rawEncryptionPdf(dictionary))).toThrow(/no admitido/);
});

test('rechaza revisiones y versiones de cifrado no admitidas', () => {
  const revision = createSecurityFixture({ family: 'r4-aes' });
  expect(() =>
    CosDocument.open(rawEncryptionPdf(revision.encryptDictionary.replace('/R 4', '/R 9'))),
  ).toThrow(/Revisión/);
  const version = createSecurityFixture({ family: 'r4-aes' });
  expect(() =>
    CosDocument.open(rawEncryptionPdf(version.encryptDictionary.replace('/V 4', '/V 3'))),
  ).toThrow(/no admitid/);
});

test('rechaza un documento cifrado sin /ID en el tráiler', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const bytes = rawEncryptionPdf(security.encryptDictionary, '/Root 1 0 R /Encrypt 900 0 R');
  expect(() => CosDocument.open(bytes)).toThrow(/\/ID/);
});

test('rechaza parámetros malformados del diccionario de cifrado', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const base = security.encryptDictionary;
  expect(() => CosDocument.open(rawEncryptionPdf(base.replace(/\/U <[^>]*>/, '')))).toThrow(/\/U/);
  expect(() => CosDocument.open(rawEncryptionPdf(base.replace(/\/O <[^>]*>/, '/O <00>')))).toThrow(
    /\/O/,
  );
  expect(() =>
    CosDocument.open(rawEncryptionPdf(base.replace('/Length 128', '/Length 40'))),
  ).toThrow(/\/Length/);
  expect(() =>
    CosDocument.open(rawEncryptionPdf(base.replace('/StmF /StdCF', '/StmF /Desconocido'))),
  ).toThrow(/Filtro criptográfico desconocido/);
  expect(() =>
    CosDocument.open(rawEncryptionPdf(base.replace('/CFM /AESV2', '/CFM /Inventado'))),
  ).toThrow(/criptográfico no admitido/);
  expect(() => CosDocument.open(rawEncryptionPdf(base.replace('/P -3904', '/P (roto)')))).toThrow(
    /\/P/,
  );
});

test('rechaza longitudes inválidas en /U de R5 y R6', () => {
  for (const family of ['r5', 'r6'] as const) {
    const security = createSecurityFixture({ family });
    const dictionary = security.encryptDictionary.replace(/\/U <[^>]*>/, '/U <00>');
    expect(() => CosDocument.open(rawEncryptionPdf(dictionary))).toThrow(/\/U/);
  }
});

test('rechaza una cadena AES con longitud inválida al resolver el objeto', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
    [5, '<< /Title <001122>> >>'],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(() => document.resolve(reference(5))).toThrow(PdfError);
});

test('interpreta los permisos de 32 bits escritos sin signo', () => {
  const security = createSecurityFixture({ family: 'r6' });
  const dictionary = security.encryptDictionary.replace('/P -3904', '/P 4294963392');
  expect(() => CosDocument.open(rawEncryptionPdf(dictionary))).not.toThrow();
  const overflow = dictionary.replace('/P 4294963392', '/P 4294967296');
  expect(() => CosDocument.open(rawEncryptionPdf(overflow))).toThrow(/\/P /);
});

test('lee un stream AES vacío que solo contiene el vector de inicialización', () => {
  const security = createSecurityFixture({ family: 'r6' });
  const objects = new Map<number, EncryptedObjectFixture>([
    [4, { dictionary: '', data: new Uint8Array(16), plaintext: true }],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(document.readStream(resolveStream(document, 4))).toHaveLength(0);
});

test('rechaza un stream AES con longitud inválida al leerlo', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const objects = new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] >>'],
    [4, { dictionary: '', data: Uint8Array.of(1, 2, 3), plaintext: true }],
  ]);
  const document = CosDocument.open(buildClassicEncryptedPdf(security, objects));
  expect(() => document.readStream(resolveStream(document, 4))).toThrow(PdfError);
});

test('cuenta lo que queda por descifrar y avisa de lo que deniega', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const bytes = buildClassicEncryptedPdf(security, sampleObjects(security));
  const roomy = CosDocument.open(bytes, { maxDecryptedBytes: 10_000 });
  const tight = CosDocument.open(bytes, { maxDecryptedBytes: 1 });

  roomy.readStream(resolveStream(roomy, 4));

  expect(roomy.remainingLimits.maxDecryptedBytes).toBeLessThan(10_000);
  expect(roomy.retentionDenied).toBe(false);
  expect(() => tight.readStream(resolveStream(tight, 4))).toThrow('conservar');
  expect(tight.retentionDenied).toBe(true);
});
