import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();

function stream(dictionary: string, content: string | Uint8Array): PdfFixture {
  return {
    dictionary,
    data: typeof content === 'string' ? encoder.encode(content) : content,
  };
}

function singlePage(
  content: string,
  resources: string,
  objects: readonly (readonly [number, PdfFixture])[],
): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /MediaBox [0 0 200.7 281.3] /Resources ${resources} /Contents 4 0 R >>`],
      [4, stream('', content)],
      ...objects,
    ]),
    '/Root 1 0 R',
  );
}

function imageSamples(width: number, height: number, channels: number): Uint8Array {
  return Uint8Array.from(
    { length: width * height * channels },
    (_, index) => (index * 37 + (index >> 4) * 11) & 0xff,
  );
}

const RESOURCES = `<<
  /ExtGState << /Half 10 0 R /Masked 11 0 R >>
  /XObject << /Im 14 0 R /Soft 15 0 R /Group 12 0 R /Still 17 0 R >>
  /Pattern << /Small 20 0 R /Huge 21 0 R /Ramp 22 0 R >>
  /Shading << /Sh 23 0 R >>
>>`;

const CONTENT = `
q 3.3 5.1 190 270 re W n
/Sh sh
/Pattern cs /Small scn 10.2 20.4 m 180.6 40.2 l 100.1 260.9 l f
/Huge scn 20.5 150.5 150.25 100.75 re f
/Ramp scn 5 5 m 60 250 l 190 30 l f*
0.2 0.7 0.3 RG 7.3 w 1 J 1 j [11 5] 2 d 15 15 m 90 270 130 10 185 265 c S
q 60.3 0 0 90.7 12.1 33.3 cm /Im Do Q
q 70.5 31.2 -24.8 66.1 90.4 120.2 cm /Im Do Q
q 0 80.2 -60.6 0 150.9 160.3 cm /Im Do Q
q 75.5 0 0 75.5 100.3 30.6 cm /Soft Do Q
q 44.1 17.9 -13.3 51.7 40.2 190.8 cm /Soft Do Q
q /Half gs /Group Do Q
q /Masked gs 0.9 0.1 0.2 rg 8.8 8.8 180 260 re f Q
q /Half gs 30.3 41.7 0.4 -0.4 90 130 cm /Still Do Q
q 100.2 140.4 m 140.4 200.6 80.8 240.2 100.2 140.4 c W* n /Sh sh Q
Q`;

export const ALL_FEATURES_PDF = singlePage(CONTENT, RESOURCES, [
  [10, '<< /ca 0.55 /CA 0.7 /BM /Multiply >>'],
  [11, '<< /SMask << /S /Luminosity /G 13 0 R >> >>'],
  [
    12,
    stream(
      '/Type /XObject /Subtype /Form /BBox [17.3 33.9 171.1 233.7] /Group << /S /Transparency /K true >> /Resources << /ExtGState << /Half 10 0 R >> >>',
      '0 0 1 rg 20.2 40.7 90.3 120.9 re f /Half gs 1 0.8 0 rg 60.6 90.1 100.5 130.3 re f',
    ),
  ],
  [
    13,
    stream(
      '/Type /XObject /Subtype /Form /BBox [11.1 21.3 188.8 266.6] /Group << /S /Transparency /CS /DeviceGray >> /Resources << /Shading << /Sh 23 0 R >> >>',
      '/Sh sh 0.5 g 30.4 60.2 m 180.8 90.6 l 70.2 250.4 l f',
    ),
  ],
  [
    14,
    stream(
      '/Type /XObject /Subtype /Image /Width 23 /Height 31 /ColorSpace /DeviceRGB /BitsPerComponent 8',
      imageSamples(23, 31, 3),
    ),
  ],
  [
    15,
    stream(
      '/Type /XObject /Subtype /Image /Width 19 /Height 17 /ColorSpace /DeviceRGB /BitsPerComponent 8 /SMask 16 0 R',
      imageSamples(19, 17, 3),
    ),
  ],
  [
    16,
    stream(
      '/Type /XObject /Subtype /Image /Width 29 /Height 13 /ColorSpace /DeviceGray /BitsPerComponent 8',
      imageSamples(29, 13, 1),
    ),
  ],
  [
    17,
    stream(
      '/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >>',
      '0.1 0.6 0.9 rg 0 0 70 70 re f 0.9 0.4 0.1 rg 30 30 70 70 re f',
    ),
  ],
  [
    20,
    stream(
      '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 9.3 7.7] /XStep 9.3 /YStep 7.7 /Resources << >>',
      '0.8 0.2 0.5 rg 1 1 m 8 3 l 4 7 l f',
    ),
  ],
  [
    21,
    stream(
      '/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 1900 1900] /XStep 41.3 /YStep 37.9 /Matrix [1 0.2 -0.1 1 3 7] /Resources << >>',
      '0.1 0.4 0.2 rg 5.5 5.5 25.2 20.8 re f 0 0 0 RG 2 w 0 0 m 40 35 l S',
    ),
  ],
  [22, '<< /Type /Pattern /PatternType 2 /Shading 23 0 R >>'],
  [
    23,
    '<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [3 7 191 263] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0.9 0.6] /C1 [0.2 0.3 0.8] /N 1.4 >> >>',
  ],
]);

export function heavyPdf(shapes: number): Uint8Array {
  let content = '/Half gs ';
  for (let index = 0; index < shapes; index++) {
    const x = (index * 13) % 90;
    const y = (index * 29) % 170;
    content += `${(index % 7) / 7} 0.4 0.6 rg ${x} ${y} m ${x + 110} ${y + 20} l ${x + 30} ${y + 110} l f `;
  }
  return singlePage(content, '<< /ExtGState << /Half 10 0 R >> >>', [[10, '<< /ca 0.4 >>']]);
}
