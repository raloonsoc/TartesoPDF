import { expect, test } from 'bun:test';
import { deflateSync } from 'node:zlib';
import { interpretPage } from '../src/content/interpreter.ts';
import { IDENTITY } from '../src/content/matrix.ts';
import { PageBudget } from '../src/cos/budget.ts';
import { buildContentPage, createRecordingTarget, interpretContent } from './content-fixtures.ts';
import { bytesFromBase64, PROGRESSIVE_RGB_420 } from './jpeg-fixtures.ts';

test('Do coloca la imagen con la CTM actual y entrega filas RGB', () => {
  const { recording, report } = interpretContent({
    contents: 'q 200 0 0 100 10 20 cm /Im Do Q',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8',
          data: Uint8Array.of(255, 0, 0, 0, 0, 255),
        },
      ],
    ],
  });

  expect(report.problemCount).toBe(0);
  expect(recording.calls).toEqual(['drawImage']);
  const call = recording.images[0];
  expect(call?.matrix).toEqual({ a: 100, b: 0, c: 0, d: -100, e: 10, f: 120 });
  const row = call?.image.rows().next();
  expect(row?.done).toBe(false);
  expect([...(row?.value ?? [])]).toEqual([255, 0, 0, 0, 0, 255]);
});

test('Do sin XObject o con un recurso que no es imagen anota un problema', () => {
  const missing = interpretContent({ contents: '0 0 m /Nope Do' });
  expect(missing.report.problemCount).toBe(1);

  const wrong = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [[4, '<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] >>']],
  });
  expect(wrong.report.problemCount).toBe(1);
  expect(wrong.recording.images).toHaveLength(0);
});

test('Do repetido de una imagen pequeña reutiliza la caché de página', () => {
  const { recording, report } = interpretContent({
    contents: '/A Do /B Do',
    resources: '<< /XObject << /A 4 0 R /B 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /Width 32 /Height 32 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
          data: bytesFromBase64(PROGRESSIVE_RGB_420),
        },
      ],
    ],
  });
  expect(report.problemCount).toBe(0);
  expect(recording.images).toHaveLength(2);
  expect(recording.images[0]?.image).toBe(recording.images[1]?.image);
  const first = recording.images[0]?.image.rows().next();
  const second = recording.images[1]?.image.rows().next();
  expect(first?.done).toBe(false);
  expect(second?.done).toBe(false);
  expect([...(first?.value ?? [])]).toEqual([...(second?.value ?? [])]);
});

test('Do repetido de una imagen que no cabe en la caché no la vuelve a preparar', () => {
  const side = 12_000;
  const { recording, report } = interpretContent({
    contents: '/Im Do /Im Do /Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode`,
          data: deflateSync(new Uint8Array((side / 8) * side)),
        },
      ],
    ],
  });
  expect(report.problemCount).toBe(0);
  expect(recording.images).toHaveLength(3);
  expect(recording.images[1]?.image).toBe(recording.images[0]?.image);
  expect(recording.images[2]?.image).toBe(recording.images[0]?.image);
});

test('Do repetido de una imagen que ya no cabe junto a otra no la vuelve a preparar', () => {
  const grayImage = (side: number) => ({
    dictionary: `/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode`,
    data: deflateSync(new Uint8Array(Math.ceil(side / 8) * side)),
  });
  const { recording, report } = interpretContent({
    contents: '/A Do /A Do /B Do /B Do',
    resources: '<< /XObject << /A 4 0 R /B 5 0 R >> >>',
    extraObjects: [
      [4, grayImage(6000)],
      [5, grayImage(4000)],
    ],
  });
  expect(report.problemCount).toBe(0);
  expect(recording.images).toHaveLength(4);
  expect(recording.images[3]?.image).toBe(recording.images[2]?.image);
});

test('decodificar una imagen grande se carga al presupuesto de trabajo de la página', () => {
  const bytes = bytesFromBase64(PROGRESSIVE_RGB_420).slice();
  let offset = 2;
  while (offset + 1 < bytes.length && !(bytes[offset] === 0xff && bytes[offset + 1] === 0xc2)) {
    offset += 1;
  }
  bytes[offset + 5] = 6000 >> 8;
  bytes[offset + 6] = 6000 & 0xff;
  bytes[offset + 7] = 6000 >> 8;
  bytes[offset + 8] = 6000 & 0xff;
  const { document, page } = buildContentPage({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /Width 6000 /Height 6000 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
          data: bytes,
        },
      ],
    ],
  });
  const recording = createRecordingTarget();
  const budget = new PageBudget({ maxWork: 100_000_000 });

  const report = interpretPage(document, page, IDENTITY, recording.target, undefined, { budget });

  expect(recording.images).toHaveLength(0);
  expect(report.completion).toEqual({ kind: 'partial', exhausted: 'work' });
});

test('la extracción de texto puede omitir Do de imagen sin cargarla', () => {
  const { recording, report } = interpretContent(
    {
      contents: '/Im Do 0 0 10 10 re f',
      resources: '<< /XObject << /Im 4 0 R >> >>',
      extraObjects: [
        [
          4,
          {
            dictionary:
              '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',
            data: Uint8Array.of(0, 1, 2),
          },
        ],
      ],
    },
    IDENTITY,
    { drawImages: false },
  );
  expect(report.problemCount).toBe(0);
  expect(recording.images).toHaveLength(0);
  expect(recording.fills).toHaveLength(1);
});

test('Do con una imagen CMYK y Decode invertido se convierte a RGB', () => {
  const { recording, report } = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary:
            '/Type /XObject /Subtype /Image /Width 2 /Height 1 /ColorSpace /DeviceCMYK /BitsPerComponent 8 /Decode [1 0 1 0 1 0 1 0]',
          data: Uint8Array.of(255, 255, 255, 255, 0, 255, 255, 255),
        },
      ],
    ],
  });
  expect(report.problemCount).toBe(0);
  const row = recording.images[0]?.image.rows().next();
  const pixels = [...(row?.value ?? [])];
  const cyan = interpretContent({ contents: '1 0 0 0 k 0 0 1 1 re f' }).recording.fills[0]?.color;
  expect(pixels).toEqual([255, 255, 255, cyan?.red, cyan?.green, cyan?.blue]);
});
