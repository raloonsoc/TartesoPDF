import { describe, expect, test } from 'bun:test';
import { fromBase64, NOISE_G4, noiseRows } from './ccitt-fixtures.ts';
import { interpretContent } from './content-fixtures.ts';
import { generic, GENERIC, pageSegment, segments } from './jbig2-segments.ts';

const WIDTH = 137;
const HEIGHT = 64;
const NOISE = noiseRows(WIDTH, HEIGHT);
const G4 = fromBase64(NOISE_G4);
const CUT_G4 = G4.subarray(0, G4.length >> 1);
const PAGE = pageSegment(WIDTH, HEIGHT);
const REGION = { number: 1, type: GENERIC, data: generic(NOISE, { template: 0 }) };
const BROKEN = { number: 2, type: GENERIC, data: [0, 1, 2] };
const JBIG2 = segments(PAGE, REGION);
const BROKEN_JBIG2 = segments(PAGE, REGION, BROKEN);
const SIZE = `/Width ${WIDTH} /Height ${HEIGHT}`;
const IMAGE = `/Type /XObject /Subtype /Image ${SIZE}`;
const FAX = `/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${WIDTH} >>`;
const BLACK_IS_1 = `/Filter /CCITTFaxDecode /DecodeParms << /K -1 /Columns ${WIDTH} /BlackIs1 true >>`;

const painted = (bit: number) => NOISE.map((row) => row.map((value) => (value === bit ? 255 : 0)));

type Object_ = { dictionary: string; data: Uint8Array };

function draw(main: Object_, mask?: Object_) {
  const { recording, report } = interpretContent({
    contents: '/Im Do',
    resources: '<< /XObject << /Im 4 0 R >> >>',
    extraObjects: [[4, main], ...(mask ? [[5, mask] as [number, Object_]] : [])],
  });
  return { image: recording.images[0]?.image, problems: report.problems };
}

function drawInline(entries: string, data: Uint8Array) {
  const contents = Buffer.concat([
    Buffer.from(`BI /W ${WIDTH} /H ${HEIGHT} ${entries} ID `),
    data,
    Buffer.from('\nEI'),
  ]);
  const { recording, report } = interpretContent({ contents });
  return { image: recording.images[0]?.image, problems: report.problems };
}

function rowsOf(plane: { rows(): Iterator<Uint8Array> } | undefined): number[][] {
  const rows: number[][] = [];
  const iterator = plane?.rows();
  for (let next = iterator?.next(); next !== undefined && !next.done; next = iterator?.next()) {
    rows.push([...next.value]);
  }
  return rows;
}

const stencil = (entries: string, data: Uint8Array): Object_ => ({
  dictionary: `${IMAGE} /ImageMask true ${entries}`,
  data,
});

const gray = (entries: string, data: Uint8Array): Object_ => ({
  dictionary: `${IMAGE} /ColorSpace /DeviceGray /BitsPerComponent 1 ${entries}`,
  data,
});

const colored = (entries: string): Object_ => ({
  dictionary: `/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 ${entries}`,
  data: Uint8Array.of(9, 8, 7),
});

describe('máscaras de imagen con CCITTFaxDecode y JBIG2Decode', () => {
  test.each([
    ['CCITT', FAX, G4, 1],
    ['CCITT con /BlackIs1', BLACK_IS_1, G4, 0],
    ['CCITT con /Decode [1 0]', `${FAX} /Decode [1 0]`, G4, 0],
    ['CCITT con /BlackIs1 y /Decode [1 0]', `${BLACK_IS_1} /Decode [1 0]`, G4, 1],
    ['JBIG2', '/Filter /JBIG2Decode', JBIG2, 1],
    ['JBIG2 con /Decode [1 0]', '/Filter /JBIG2Decode /Decode [1 0]', JBIG2, 0],
  ])('pinta con %s los píxeles que toca', (_name, entries, data, bit) => {
    const result = draw(stencil(entries, data));

    expect(result.problems).toEqual([]);
    expect(result.image?.format).toBe('stencil');
    expect(rowsOf(result.image)).toEqual(painted(bit));
  });

  test.each([
    ['CCITT', '/IM true /F /CCF /DP << /K -1 /Columns 137 >>', G4],
    ['JBIG2', '/IM true /F /JBIG2Decode', JBIG2],
  ])('pinta en línea con %s', (_name, entries, data) => {
    const result = drawInline(entries, data);

    expect(result.problems).toEqual([]);
    expect(rowsOf(result.image)).toEqual(painted(1));
  });

  test.each([
    ['CCITT truncado', FAX, CUT_G4],
    ['JBIG2 roto', '/Filter /JBIG2Decode', BROKEN_JBIG2],
  ])('anota el problema de un %s', (_name, entries, data) => {
    const result = draw(stencil(entries, data));

    expect(result.image?.format).toBe('stencil');
    expect(result.problems).toHaveLength(1);
  });
});

describe('máscaras aparte y conversión de color con CCITTFaxDecode y JBIG2Decode', () => {
  const opaqueWhere = (bit: number) => painted(bit);

  test.each([
    ['CCITT', FAX, G4, CUT_G4],
    ['JBIG2', '/Filter /JBIG2Decode', JBIG2, BROKEN_JBIG2],
  ])('/Mask con %s cubre y anota sus problemas', (_name, entries, data, cut) => {
    const whole = draw(colored('/Mask 5 0 R'), stencil(entries, data));
    const broken = draw(colored('/Mask 5 0 R'), stencil(entries, cut));

    expect(whole.problems).toEqual([]);
    expect(rowsOf(whole.image?.coverage)).toEqual(opaqueWhere(1));
    expect(broken.problems).toHaveLength(1);
    expect(broken.image?.coverage?.problem).toBeDefined();
  });

  test.each([
    ['CCITT', FAX, G4, CUT_G4],
    ['JBIG2', '/Filter /JBIG2Decode', JBIG2, BROKEN_JBIG2],
  ])('/SMask con %s cubre y anota sus problemas', (_name, entries, data, cut) => {
    const whole = draw(colored('/SMask 5 0 R'), gray(entries, data));
    const broken = draw(colored('/SMask 5 0 R'), gray(entries, cut));

    expect(whole.problems).toEqual([]);
    expect(rowsOf(whole.image?.coverage)).toEqual(painted(0));
    expect(broken.problems).toHaveLength(1);
  });

  const indexed = (entries: string, data: Uint8Array): Object_ => ({
    dictionary: `${IMAGE} /ColorSpace [/Indexed /DeviceRGB 1 <000000FF0000>] /BitsPerComponent 1 ${entries}`,
    data,
  });

  test.each([
    ['CCITT', FAX, G4, CUT_G4],
    ['JBIG2', '/Filter /JBIG2Decode', JBIG2, BROKEN_JBIG2],
  ])(
    'Indexed de 1 bit con %s da sus colores y anota sus problemas',
    (_name, entries, data, cut) => {
      const whole = draw(indexed(entries, data));

      expect(whole.problems).toEqual([]);
      expect(rowsOf(whole.image)).toEqual(
        NOISE.map((row) => row.flatMap((value) => (value === 1 ? [0, 0, 0] : [255, 0, 0]))),
      );
      expect(draw(indexed(entries, cut)).problems).toHaveLength(1);
    },
  );

  test.each([
    ['CCITT', FAX, G4, CUT_G4],
    ['JBIG2', '/Filter /JBIG2Decode', JBIG2, BROKEN_JBIG2],
  ])('el rango de color con %s vuelve transparente y anota', (_name, entries, data, cut) => {
    const whole = draw(gray(`${entries} /Mask [1 1]`, data));

    expect(whole.problems).toEqual([]);
    expect(rowsOf(whole.image).map((row) => row.filter((_, index) => index % 4 === 3))).toEqual(
      painted(1),
    );
    expect(draw(gray(`${entries} /Mask [1 1]`, cut)).problems).toHaveLength(1);
  });

  test.each([
    ['CCITT', FAX, CUT_G4],
    ['JBIG2', '/Filter /JBIG2Decode', BROKEN_JBIG2],
  ])('una imagen con %s roto y /SMask sana anota el problema', (_name, entries, cut) => {
    const result = draw(gray(`${entries} /SMask 5 0 R`, cut), gray('', new Uint8Array(1152)));

    expect(result.image?.format).toBe('rgba-premultiplied');
    expect(result.problems).toHaveLength(1);
  });
});
