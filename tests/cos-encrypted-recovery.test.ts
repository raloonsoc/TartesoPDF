import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { CosDocument } from '../src/cos/document.ts';
import type { PdfObject } from '../src/cos/objects.ts';
import { readPages } from '../src/cos/page-tree.ts';
import { openDocument } from '../src/render/open-document.ts';
import {
  buildClassicEncryptedPdf,
  buildCompressedEncryptedPdf,
  createSecurityFixture,
  type EncryptedObjectFixture,
  type SecurityFamily,
  type SecurityFixture,
} from './encryption-fixtures.ts';
import { buildClassicPdf } from './pdf-builder.ts';
import {
  BAR_GLYPH,
  buildTextPdf,
  EMPTY_GLYPH,
  type EmbeddedFontSpec,
  SQUARE_GLYPH,
} from './text-fixtures.ts';

const FAMILIES: readonly SecurityFamily[] = ['r2', 'r3', 'r4-rc4', 'r4-aes', 'r5', 'r6'];
const CONTENT = 'BT /F1 12 Tf 10 20 Td (hola) Tj ET';
const SIDE = 100;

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

function latin1(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('latin1');
}

function fromLatin1(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'latin1'));
}

function breakStartXref(bytes: Uint8Array): Uint8Array {
  return fromLatin1(latin1(bytes).replace(/startxref\n\d+/, 'startxref\n999999999'));
}

function append(bytes: Uint8Array, tail: string): Uint8Array {
  return fromLatin1(latin1(bytes) + tail);
}

function sampleObjects(security: SecurityFixture): Map<number, EncryptedObjectFixture> {
  return new Map<number, EncryptedObjectFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R >>'],
    [4, { dictionary: '/Filter /FlateDecode', data: deflateSync(fromLatin1(CONTENT)) }],
    [5, `<< /Title ${security.string('secreto', 5)} >>`],
  ]);
}

function plainObjects(extra = ''): Map<number, string | { dictionary: string; data: Uint8Array }> {
  return new Map<number, string | { dictionary: string; data: Uint8Array }>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 120 340] /Contents 4 0 R ${extra} >>`],
    [4, { dictionary: '/Filter /FlateDecode', data: deflateSync(fromLatin1(CONTENT)) }],
    [5, '<< /Title (secreto) >>'],
  ]);
}

function reference(objectNumber: number, generation = 0) {
  return { kind: 'reference' as const, objectNumber, generation };
}

function content(document: CosDocument, generation = 0): string {
  const value = document.resolve(reference(4, generation));
  if (typeof value !== 'object' || value?.kind !== 'stream') throw new Error('Falta el stream');
  return latin1(document.readStream(value));
}

function title(document: CosDocument): string {
  const value: PdfObject = document.resolve(reference(5));
  if (typeof value !== 'object' || value?.kind !== 'dictionary') throw new Error('Falta /Info');
  const entry = value.entries.get('Title');
  if (typeof entry !== 'object' || entry?.kind !== 'string') throw new Error('Falta /Title');
  return latin1(entry.bytes);
}

function expectReadable(bytes: Uint8Array): void {
  const document = CosDocument.open(bytes);
  expect(readPages(document)).toHaveLength(1);
  expect(content(document)).toBe(CONTENT);
  expect(title(document)).toBe('secreto');
}

function textPdf(family: SecurityFamily): Uint8Array {
  const security = createSecurityFixture({ family });
  return buildTextPdf({
    fonts: [TEXT_FONT],
    content: 'BT /F1 100 Tf 20 100 Td (AB) Tj ET',
    finish: (objects) => buildClassicEncryptedPdf(security, objects),
  });
}

function fakeTrailer(entries: string): string {
  return `trailer\n<< /Size 1000 /Root 1 0 R ${entries} >>\n`;
}

const FOREIGN_ID = '/ID [<ffeeddccbbaa99887766554433221100> <ffeeddccbbaa99887766554433221100>]';

test.each(FAMILIES)('dibuja un documento %s cifrado y con startxref erróneo', (family) => {
  const original = textPdf(family);
  const expected = openDocument(original).renderPage(0, SIDE);
  const document = openDocument(breakStartXref(original));
  expect(document.renderPage(0, SIDE)).toEqual(expected);
  expect(document.pageText(0).glyphs.map((glyph) => glyph.text)).toEqual(['A', 'B']);
});

test.each(FAMILIES)(
  'reconstruye un documento %s con object streams y stream xref sin descifrar dos veces',
  (family) => {
    const security = createSecurityFixture({ family });
    const objects = sampleObjects(security);
    objects.set(5, '<< /Title (secreto) >>');
    expectReadable(breakStartXref(buildCompressedEncryptedPdf(security, objects)));
  },
);

test.each(FAMILIES)('reconstruye un documento %s sin startxref y truncado', (family) => {
  const security = createSecurityFixture({ family });
  const text = latin1(buildClassicEncryptedPdf(security, sampleObjects(security)));
  expectReadable(fromLatin1(text.slice(0, text.lastIndexOf('startxref'))));
});

test.each(FAMILIES)('reconstruye un documento %s con /Encrypt directo', (family) => {
  const security = createSecurityFixture({ family });
  const bytes = buildClassicEncryptedPdf(security, sampleObjects(security), '', {
    directEncryptDictionary: true,
  });
  expectReadable(breakStartXref(bytes));
});

test.each(['r4-aes', 'r6'] as const)(
  'respeta EncryptMetadata false, Identity y /Crypt al reconstruir %s',
  (family) => {
    const security = createSecurityFixture({ family, encryptMetadata: false });
    const objects = sampleObjects(security);
    objects.set(6, {
      dictionary: '/Type /Metadata /Subtype /XML',
      data: fromLatin1('<xmp/>'),
      plaintext: true,
    });
    objects.set(7, {
      dictionary: '/Filter [/Crypt]',
      data: fromLatin1('en claro'),
      plaintext: true,
    });
    const document = CosDocument.open(breakStartXref(buildClassicEncryptedPdf(security, objects)));
    for (const [number, expected] of [
      [6, '<xmp/>'],
      [7, 'en claro'],
    ] as const) {
      const value = document.resolve(reference(number));
      if (typeof value !== 'object' || value?.kind !== 'stream') throw new Error('Falta stream');
      expect(latin1(document.readStream(value))).toBe(expected);
    }
    expect(content(document)).toBe(CONTENT);
  },
);

test.each(FAMILIES)('dice que %s pide contraseña al reconstruir', (family) => {
  const security = createSecurityFixture({ family, userPassword: 'clave', ownerPassword: '' });
  const bytes = breakStartXref(buildClassicEncryptedPdf(security, sampleObjects(security)));
  expect(() => CosDocument.open(bytes)).toThrow(/requiere una contraseña/);
});

test('dice que el dañado es el cifrado cuando falta su diccionario', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const bytes = latin1(buildClassicEncryptedPdf(security, sampleObjects(security)));
  const damaged = fromLatin1(bytes.replace('900 0 obj', '900 0 xbj'));
  expect(() => CosDocument.open(breakStartXref(damaged))).toThrow(/Diccionario de cifrado/);
});

test.each(FAMILIES)('no se deja engañar por trailers falsos en %s', (family) => {
  const security = createSecurityFixture({ family });
  const stranger = createSecurityFixture({ family, userPassword: 'otra' });
  const bytes = breakStartXref(buildClassicEncryptedPdf(security, sampleObjects(security)));
  const tail =
    `901 0 obj\n${stranger.encryptDictionary}\nendobj\n` +
    fakeTrailer(`/Encrypt 901 0 R ${FOREIGN_ID}`) +
    fakeTrailer(`/Encrypt 902 0 R ${FOREIGN_ID}`);
  expectReadable(append(bytes, tail));
});

test.each(FAMILIES)('elige entre diccionarios de cifrado repetidos en %s', (family) => {
  const security = createSecurityFixture({ family });
  const stranger = createSecurityFixture({ family, userPassword: 'otra' });
  const bytes = breakStartXref(buildClassicEncryptedPdf(security, sampleObjects(security)));
  expectReadable(append(bytes, `900 0 obj\n${stranger.encryptDictionary}\nendobj\n`));
});

test.each(FAMILIES)('descifra un objeto redefinido con su generación en %s', (family) => {
  const security = createSecurityFixture({ family });
  const bytes = breakStartXref(buildClassicEncryptedPdf(security, sampleObjects(security)));
  const data = security.encryptStream(fromLatin1('redefinido'), 4, 1);
  const tail = `4 1 obj\n<< /Length ${data.length} >>\nstream\n${latin1(data)}\nendstream\nendobj\n`;
  expect(content(CosDocument.open(append(bytes, tail)), 1)).toBe('redefinido');
});

test('no descifra por un /Encrypt suelto en un objeto, una cadena, un comentario o un stream', () => {
  const security = createSecurityFixture({ family: 'r6' });
  const objects = plainObjects('/Encrypt 900 0 R /Nota (trailer << /Encrypt 900 0 R >>)');
  objects.set(6, {
    dictionary: '',
    data: fromLatin1(`\n${fakeTrailer('/Encrypt 900 0 R')}`),
  });
  objects.set(7, '<< /Type /XRef /Encrypt 900 0 R >>');
  objects.set(900, security.encryptDictionary);
  const bytes = breakStartXref(buildClassicPdf(objects, '/Root 1 0 R'));
  expectReadable(append(bytes, `% trailer << /Encrypt 900 0 R >>\n`));
});

test.each(['', 'trailer\n% /Encrypt 900 0 R\n<< (roto /Encrypt 900 0 R'])(
  'no toma por cifrado un tráiler roto que solo lo nombra en comentarios y cadenas',
  (tail) => {
    expectReadable(append(breakStartXref(buildClassicPdf(plainObjects(), '/Root 1 0 R')), tail));
  },
);

test.each(FAMILIES)(
  'no descifra un documento en claro por un trailer falso que autentica en %s',
  (family) => {
    const security = createSecurityFixture({ family });
    const bytes = breakStartXref(buildClassicPdf(plainObjects(), '/Root 1 0 R'));
    const tail =
      `900 0 obj\n${security.encryptDictionary}\nendobj\n` +
      fakeTrailer(`/Encrypt 900 0 R ${security.trailerEntries}`);
    expectReadable(append(bytes, tail));
  },
);

test('no descifra un documento en claro sin comprimir por un trailer falso', () => {
  const security = createSecurityFixture({ family: 'r6' });
  const objects = plainObjects();
  objects.set(4, { dictionary: '', data: fromLatin1(CONTENT) });
  const bytes = breakStartXref(buildClassicPdf(objects, '/Root 1 0 R'));
  const tail =
    `900 0 obj\n${security.encryptDictionary}\nendobj\n` + fakeTrailer('/Encrypt 900 0 R');
  expectReadable(append(bytes, tail));
});

test('ignora un trailer falso que apunta a la nada en un documento en claro', () => {
  const bytes = breakStartXref(buildClassicPdf(plainObjects(), '/Root 1 0 R'));
  expectReadable(append(bytes, fakeTrailer('/Encrypt 77 0 R')));
});

test.each(['r2', 'r4-aes', 'r6'] as const)('abre %s sin /ID con la cadena vacía', (family) => {
  const security = createSecurityFixture({ family, withoutId: true });
  expectReadable(breakStartXref(buildClassicEncryptedPdf(security, sampleObjects(security))));
});

test('avisa de que falta /ID cuando la clave no se comprueba sin él', () => {
  const security = createSecurityFixture({ family: 'r4-aes' });
  const bytes = latin1(buildClassicEncryptedPdf(security, sampleObjects(security)));
  const damaged = fromLatin1(bytes.replace('/ID [', '/XX ['));
  expect(() => CosDocument.open(breakStartXref(damaged))).toThrow(/falta \/ID/);
});

test.each(FAMILIES)('no entrega %s cuando se ha perdido el tráiler', (family) => {
  const security = createSecurityFixture({ family });
  const text = latin1(buildClassicEncryptedPdf(security, sampleObjects(security)));
  const cut = fromLatin1(text.slice(0, text.lastIndexOf('xref\n0 1')));
  expect(() => CosDocument.open(cut)).toThrow(/cifrado.*tráiler/);
});

function misplace(bytes: Uint8Array, number: number): Uint8Array {
  const entry = new RegExp(`\\n${number} 1\\n\\d{10}`);
  return fromLatin1(latin1(bytes).replace(entry, `\n${number} 1\n0000000002`));
}

test.each(FAMILIES)('reconstruye %s si la xref apunta mal a /Encrypt', (family) => {
  const security = createSecurityFixture({ family });
  expectReadable(misplace(buildClassicEncryptedPdf(security, sampleObjects(security)), 900));
});

test.each(FAMILIES)('reconstruye %s si el árbol de páginas lo exige al abrir', (family) => {
  const expected = openDocument(textPdf(family)).renderPage(0, SIDE);
  const document = openDocument(misplace(textPdf(family), 2));
  expect(document.renderPage(0, SIDE)).toEqual(expected);
});

test('no reinicia el plazo de apertura al autenticar candidatos', () => {
  const security = createSecurityFixture({ family: 'r6', userPassword: 'clave' });
  let bytes = breakStartXref(buildClassicEncryptedPdf(security, sampleObjects(security)));
  for (let number = 901; number < 941; number += 1) {
    bytes = append(bytes, fakeTrailer(`/Encrypt ${number} 0 R`));
  }
  let time = 0;
  const now = (): number => {
    time += 1;
    return time;
  };
  expect(() => CosDocument.open(bytes, { maxOpenMilliseconds: 30, now })).toThrow(/plazo/);
});
