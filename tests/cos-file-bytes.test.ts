import { describe, expect, test } from 'bun:test';
import { CosDocument } from '../src/cos/document.ts';
import { FileBytes, type FileLayout, type FileReader } from '../src/cos/file-bytes.ts';
import { PdfError } from '../src/cos/pdf-error.ts';
import { buildClassicEncryptedPdf, createSecurityFixture } from './encryption-fixtures.ts';
import { ALL_FEATURES_PDF } from './parallel-fixtures.ts';
import { buildClassicPdf, buildCompressedPdf } from './pdf-builder.ts';

const encoder = new TextEncoder();
const DAMAGE_STEP = 7;
const SMALL_LAYOUTS: readonly FileLayout[] = [
  { blockBytes: 16, windowBytes: 1 },
  { blockBytes: 7, windowBytes: 160 },
];
const OBJECTS = numbered([
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Contents 4 0 R /Note (${'nota '.repeat(60)}) >>`,
  '<< /Length 5 0 R >>\nstream\n0 0 5 5 re f\nendstream',
  '12',
  `[ 1 ${' '.repeat(300)} 0 R 7${' '.repeat(200)}]`,
  `<< /Length 900 >>\nstream\n${'x'.repeat(400)}\nendstream % ${'c'.repeat(200)}\n`,
  `<< /A 1 0 ${' '.repeat(300)} R /B 2 >>`,
  `<< /Length 3 >>\nstream\nabc\nendstream${' '.repeat(4080)}endobjx`,
  `(${'-'.repeat(3000)})`,
]);

function numbered(objects: readonly string[]): ReadonlyMap<number, string> {
  return new Map(objects.map((object, index) => [index + 1, object]));
}

type CountedReader = FileReader & { readBytes(): number };

function countedReader(bytes: Uint8Array): CountedReader {
  let total = 0;
  return {
    length: bytes.length,
    read(target, position) {
      const part = bytes.subarray(position, position + target.length);
      target.set(part);
      total += part.length;
      return part.length;
    },
    readBytes: () => total,
  };
}

function attempt(task: () => unknown): unknown {
  try {
    return task();
  } catch (error) {
    if (error instanceof PdfError) return `${error.name}: ${error.message}`;
    throw error;
  }
}

function contents(source: Uint8Array | FileBytes): unknown {
  return attempt(() => {
    const document = CosDocument.open(source);
    return Array.from({ length: 24 }, (_, index) =>
      attempt(() => {
        const value = document.resolve({
          kind: 'reference',
          objectNumber: index + 1,
          generation: 0,
        });
        if (typeof value !== 'object' || value?.kind !== 'stream') return value;
        return [value.dictionary, attempt(() => document.readStream(value))];
      }),
    );
  });
}

function sparsePdf(paddingBytes: number): Uint8Array {
  const padding = `<< /Length ${paddingBytes} >>\nstream\n${' '.repeat(paddingBytes)}\nendstream`;
  return buildClassicPdf(new Map([[9, padding], ...OBJECTS]));
}

function offsetsToLineEnding(bytes: Uint8Array): Uint8Array {
  const text = Buffer.from(bytes).toString('latin1');
  const shifted = text.replace(/^(\d{10}) 00000 n/gm, (_row, offset: string) => {
    return `${String(Number(offset) - 1).padStart(10, '0')} 00000 n`;
  });
  return new Uint8Array(Buffer.from(shifted, 'latin1'));
}

const DOCUMENTS: readonly (readonly [string, Uint8Array])[] = [
  ['clásico', buildClassicPdf(OBJECTS)],
  ['con offsets al fin de línea anterior', offsetsToLineEnding(buildClassicPdf(OBJECTS))],
  ['comprimido', buildCompressedPdf(OBJECTS, '', '', undefined, new Set([4, 7]))],
  ['con todas las funciones', ALL_FEATURES_PDF],
  ['cifrado', buildClassicEncryptedPdf(createSecurityFixture({ family: 'r4-aes' }), OBJECTS)],
];

describe('leer un documento a trozos', () => {
  test.each(DOCUMENTS)('%s: da lo mismo que leerlo entero', (_name, bytes) => {
    const whole = contents(bytes);

    expect(whole).toBeArray();
    for (const layout of SMALL_LAYOUTS) {
      expect(contents(FileBytes.onDemand(countedReader(bytes), layout))).toEqual(whole);
    }
  });

  test('da lo mismo que leerlo entero al truncarlo por cualquier sitio', () => {
    const bytes = buildClassicPdf(OBJECTS);
    for (let length = 0; length < bytes.length; length += DAMAGE_STEP) {
      const part = bytes.slice(0, length);
      for (const layout of SMALL_LAYOUTS) {
        expect(contents(FileBytes.onDemand(countedReader(part), layout))).toEqual(contents(part));
      }
    }
  });

  test('da lo mismo que leerlo entero con un byte cambiado en cualquier sitio', () => {
    const bytes = buildClassicPdf(OBJECTS);
    for (let position = 0; position < bytes.length; position += DAMAGE_STEP) {
      const damaged = bytes.slice();
      damaged[position] = 0x28;
      for (const layout of SMALL_LAYOUTS) {
        const read = contents(FileBytes.onDemand(countedReader(damaged), layout));
        expect(read).toEqual(contents(damaged));
      }
    }
  });

  test('no lee los objetos que nadie pide', () => {
    const paddingBytes = 32 * 1024 * 1024;
    const reader = countedReader(sparsePdf(paddingBytes));
    const document = CosDocument.open(FileBytes.onDemand(reader));

    expect(document.resolve({ kind: 'reference', objectNumber: 5, generation: 0 })).toBe(12);
    expect(reader.readBytes()).toBeLessThan(paddingBytes / 4);
  });

  test('no lee dos veces el mismo trozo', () => {
    const bytes = encoder.encode('0123456789'.repeat(20));
    const reader = countedReader(bytes);
    const file = FileBytes.onDemand(reader, { blockBytes: 16, windowBytes: 16 });
    file.upTo(30, 40);
    file.upTo(10, 60);
    file.all();

    expect(file.all()).toEqual(bytes);
    expect(reader.readBytes()).toBe(bytes.length);
  });

  test('completa un trozo aunque el lector entregue menos de lo pedido', () => {
    const bytes = encoder.encode('0123456789'.repeat(20));
    const file = FileBytes.onDemand({
      length: bytes.length,
      read(target, position) {
        target.set(bytes.subarray(position, position + 3).subarray(0, target.length));
        return Math.min(3, target.length);
      },
    });

    expect(file.all()).toEqual(bytes);
  });

  test('un fichero que encoge mientras se lee da PdfError', () => {
    const file = FileBytes.onDemand({ length: 100, read: () => 0 });

    expect(() => file.all()).toThrow(PdfError);
  });

  test('un fallo al leer da PdfError con su causa', () => {
    const cause = new Error('EIO');
    const file = FileBytes.onDemand({
      length: 100,
      read() {
        throw cause;
      },
    });

    expect(attempt(() => file.all())).toContain('No se pudo leer un trozo del fichero');
  });
});
