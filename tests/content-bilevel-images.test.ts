import { describe, expect, test } from 'bun:test';
import {
  bitsToBytes,
  fromBase64,
  noiseRows,
  NOISE_G3_1D,
  NOISE_G3_2D_FILL,
  NOISE_G4,
} from './ccitt-fixtures.ts';
import { interpretContent } from './content-fixtures.ts';

const WIDTH = 137;
const HEIGHT = 64;
const encoder = new TextEncoder();

const EXPECTED = noiseRows(WIDTH, HEIGHT).map((row) =>
  row.flatMap((pixel) => (pixel === 1 ? [0, 0, 0] : [255, 255, 255])),
);

function drawImage(entries: string, data: Uint8Array, width = WIDTH, height = HEIGHT) {
  const { recording, report } = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [
      [
        4,
        {
          dictionary: `/Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 1 ${entries}`,
          data,
        },
      ],
    ],
  });
  const image = recording.images[0]?.image;
  const rows: number[][] = [];
  const iterator = image?.rows();
  for (let next = iterator?.next(); next !== undefined && !next.done; next = iterator?.next()) {
    rows.push([...next.value]);
  }
  return { rows, problems: report.problems };
}

describe('imágenes CCITTFaxDecode', () => {
  test.each([
    ['G3 1-D', NOISE_G3_1D, '/K 0 /EndOfLine true'],
    ['G3 2-D', NOISE_G3_2D_FILL, '/K 4 /EndOfLine true /EncodedByteAlign true'],
    ['G4', NOISE_G4, '/K -1'],
    ['G4 con altura errónea', NOISE_G4, '/K -1 /Rows 3'],
  ])('dibuja la variante %s', (_name, data, parameters) => {
    const result = drawImage(
      `/Filter /CCITTFaxDecode /DecodeParms << ${parameters} /Columns ${WIDTH} >>`,
      fromBase64(data),
    );

    expect(result.problems).toEqual([]);
    expect(result.rows).toEqual(EXPECTED);
  });

  test('/BlackIs1 invierte las muestras y /Decode las devuelve a su sitio', () => {
    const result = drawImage(
      `/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${WIDTH} /BlackIs1 true >> /Decode [1 0]`,
      fromBase64(NOISE_G4),
    );

    expect(result.rows).toEqual(EXPECTED);
  });

  test('dibuja las filas buenas de unos datos truncados y lo anota', () => {
    const data = fromBase64(NOISE_G4);
    const result = drawImage(
      `/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${WIDTH} >>`,
      data.subarray(0, data.length >> 1),
    );

    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain('CCITT');
    expect(result.rows.slice(0, 4)).toEqual(EXPECTED.slice(0, 4));
    expect(result.rows.at(-1)).toEqual(new Array(WIDTH * 3).fill(255));
  });

  test.each([
    ['con EOFB', '001 1000 11 000000000001 000000000001', ''],
    ['sin EOFB', '001 1000 11', '/EndOfBlock false /Rows 1'],
  ])('encuentra el final de una imagen en línea %s', (_name, bits, extra) => {
    const data = bitsToBytes(bits);
    const contents = Buffer.concat([
      encoder.encode(`BI /W 5 /H 1 /CS /G /BPC 1 /F /CCF /DP << /K -1 /Columns 5 ${extra} >> ID `),
      data,
      encoder.encode('\nEI\n0 0 10 10 re f'),
    ]);
    const { recording, report } = interpretContent({ contents });

    expect(report.problems).toEqual([]);
    expect(recording.calls).toEqual(['drawImage', 'fill']);
    const row = recording.images[0]?.image.rows().next().value;
    expect([...(row ?? [])]).toEqual([
      255, 255, 255, 255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0,
    ]);
  });
});
