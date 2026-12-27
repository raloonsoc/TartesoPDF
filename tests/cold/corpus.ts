import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import { buildClassicPdf, type PdfFixture } from '../pdf-builder.ts';
import { encodeGrayJpeg } from './jpeg-encoder.ts';

export type CorpusDocument = {
  readonly name: string;
  readonly set: 'normal' | 'postscript';
  readonly bytes: Uint8Array;
};

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 40;
const EMBEDDED_FONT = resolve(
  import.meta.dir,
  '../../src/fonts/fallback/LiberationMono-Regular.ttf',
);
const MONO_ADVANCE = 600;
const FIRST_CHARACTER = 32;
const LAST_CHARACTER = 126;
const SCAN_WIDTH = 1654;
const SCAN_HEIGHT = 2338;
const POSTSCRIPT_ROUNDS = 16;
const POSTSCRIPT_SIDE = 260;
const WORDS =
  'el motor lee cada pagina del documento y conserva su texto para poder buscarlo despues factura total importe fecha cliente referencia'.split(
    ' ',
  );

const encoder = new TextEncoder();

function postscriptRound(_: unknown, round: number): string {
  return [
    `2 index ${number(3.5 + round)} mul`,
    `2 index ${number(7.25 - round / 4)} mul add`,
    `cvi ${round} add 7 mod 3 gt`,
    '{ 0.061 add } { 0.937 mul } ifelse',
    'dup 1.0 gt { 1.0 sub } if',
  ].join(' ');
}

export const POSTSCRIPT_PROGRAM = `{ 0.0 ${Array.from({ length: POSTSCRIPT_ROUNDS }, postscriptRound).join(' ')} 3 1 roll }`;

type Random = () => number;

function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function number(value: number): string {
  return value.toFixed(2);
}

function compressed(data: Uint8Array | string, dictionary = ''): PdfFixture {
  const bytes = typeof data === 'string' ? encoder.encode(data) : data;
  return { dictionary: `/Filter /FlateDecode ${dictionary}`, data: deflateSync(bytes) };
}

function singlePage(
  content: string,
  resources: string,
  objects: readonly (readonly [number, PdfFixture])[] = [],
): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << ${resources} >> /Contents 4 0 R >>`,
      ],
      [4, compressed(content)],
      ...objects,
    ]),
    '/Root 1 0 R',
  );
}

function sentence(random: Random, words: number): string {
  return Array.from({ length: words }, () => WORDS[Math.floor(random() * WORDS.length)]).join(' ');
}

function textDocument(): Uint8Array {
  const random = seeded(1);
  const lines: string[] = [`BT /H 18 Tf ${MARGIN} 800 Td (Informe de actividad) Tj ET`];
  for (let line = 0; line < 46; line += 1) {
    lines.push(`BT /T 10 Tf ${MARGIN} ${780 - line * 12} Td (${sentence(random, 14)}) Tj ET`);
  }
  for (let line = 0; line < 18; line += 1) {
    lines.push(`BT /M 8 Tf ${MARGIN} ${220 - line * 10} Td (${sentence(random, 12)}) Tj ET`);
  }
  const widths = new Array<number>(LAST_CHARACTER - FIRST_CHARACTER + 1).fill(MONO_ADVANCE);
  const program = readFileSync(EMBEDDED_FONT);
  return singlePage(lines.join('\n'), '/Font << /H 5 0 R /T 6 0 R /M 7 0 R >>', [
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>'],
    [6, '<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>'],
    [
      7,
      `<< /Type /Font /Subtype /TrueType /BaseFont /LiberationMono /Encoding /WinAnsiEncoding /FirstChar ${FIRST_CHARACTER} /LastChar ${LAST_CHARACTER} /Widths [${widths.join(' ')}] /FontDescriptor 8 0 R >>`,
    ],
    [
      8,
      '<< /Type /FontDescriptor /FontName /LiberationMono /Flags 33 /FontBBox [0 -300 600 900] /ItalicAngle 0 /Ascent 833 /Descent -300 /CapHeight 660 /StemV 80 /FontFile2 9 0 R >>',
    ],
    [9, compressed(program, `/Length1 ${program.length}`)],
  ]);
}

function vectorContent(random: Random, shapes: number): string {
  const parts: string[] = [];
  for (let shape = 0; shape < shapes; shape += 1) {
    const x = MARGIN + random() * (PAGE_WIDTH - 2 * MARGIN);
    const y = MARGIN + random() * (PAGE_HEIGHT - 2 * MARGIN);
    const size = 4 + random() * 40;
    const color = `${number(random())} ${number(random())} ${number(random())}`;
    parts.push(
      `${color} rg ${color} RG ${number(0.3 + random() * 2)} w`,
      `${number(x)} ${number(y)} m ${number(x + size)} ${number(y + size / 3)} ${number(x + size / 2)} ${number(y + size)} ${number(x)} ${number(y + size / 2)} c h`,
      shape % 3 === 0 ? 'f' : shape % 3 === 1 ? 'S' : 'B',
    );
  }
  return parts.join('\n');
}

function vectorDocument(): Uint8Array {
  const grid: string[] = ['0.8 G 0.5 w [3 2] 0 d'];
  for (let line = 0; line <= 40; line += 1) {
    const y = MARGIN + line * 19;
    grid.push(`${MARGIN} ${y} m ${PAGE_WIDTH - MARGIN} ${y} l S`);
  }
  return singlePage(`${grid.join('\n')}\n[] 0 d\n${vectorContent(seeded(2), 500)}`, '');
}

function scannedSamples(random: Random): Uint8Array {
  const samples = new Uint8Array(SCAN_WIDTH * SCAN_HEIGHT);
  for (let index = 0; index < samples.length; index += 1) {
    samples[index] = 236 + Math.floor(random() * 12);
  }
  for (let top = 180; top < SCAN_HEIGHT - 180; top += 46) {
    for (let left = 160; left < SCAN_WIDTH - 180; left += 18) {
      if (random() < 0.18) continue;
      const width = 6 + Math.floor(random() * 10);
      for (let y = top; y < top + 22; y += 1) {
        for (let x = left; x < left + width; x += 1) {
          if (random() < 0.7) samples[y * SCAN_WIDTH + x] = 30 + Math.floor(random() * 50);
        }
      }
    }
  }
  return samples;
}

function scanDocument(): Uint8Array {
  const jpeg = encodeGrayJpeg(scannedSamples(seeded(3)), SCAN_WIDTH, SCAN_HEIGHT);
  return singlePage(
    `q ${PAGE_WIDTH} 0 0 ${PAGE_HEIGHT} 0 0 cm /S Do Q`,
    '/XObject << /S 5 0 R >>',
    [
      [
        5,
        {
          dictionary: `/Type /XObject /Subtype /Image /Width ${SCAN_WIDTH} /Height ${SCAN_HEIGHT} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode`,
          data: jpeg,
        },
      ],
    ],
  );
}

function transparencyDocument(): Uint8Array {
  const random = seeded(4);
  const group = `/Half gs ${vectorContent(random, 60)}`;
  const content = [
    `/Half gs ${vectorContent(random, 80)}`,
    `q /Multiply gs ${vectorContent(random, 60)} Q`,
    'q /Group gs /G Do Q',
    'q /Masked gs 0.1 0.3 0.7 rg 60 60 475 300 re f Q',
  ].join('\n');
  const box = `[0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}]`;
  const resources = '/ExtGState << /Half << /ca 0.5 /CA 0.5 >> >>';
  return singlePage(
    content,
    '/ExtGState << /Half << /ca 0.5 /CA 0.5 >> /Multiply << /BM /Multiply >> /Group << /ca 0.6 >> /Masked << /SMask << /S /Luminosity /G 6 0 R >> >> >> /XObject << /G 5 0 R >>',
    [
      [
        5,
        compressed(
          group,
          `/Type /XObject /Subtype /Form /BBox ${box} /Group << /S /Transparency >> /Resources << ${resources} >>`,
        ),
      ],
      [
        6,
        compressed(
          '/Sh sh',
          `/Type /XObject /Subtype /Form /BBox ${box} /Group << /S /Transparency /CS /DeviceGray >> /Resources << /Shading << /Sh << /ShadingType 2 /ColorSpace /DeviceGray /Coords [60 0 535 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >> >> >> >>`,
        ),
      ],
    ],
  );
}

function gradientDocument(): Uint8Array {
  const content: string[] = [
    'q 40 600 515 200 re W n /Axial sh Q',
    'q 40 370 515 200 re W n /Radial sh Q',
    'q 40 140 515 200 re W n /Stitched sh Q',
    '/Spot cs',
  ];
  for (let step = 0; step < 24; step += 1) {
    content.push(`${number((step + 1) / 24)} scn ${40 + step * 21.4} 60 20 60 re f`);
  }
  const ramp = (from: string, to: string) =>
    `<< /FunctionType 2 /Domain [0 1] /C0 [${from}] /C1 [${to}] /N 1 >>`;
  return singlePage(
    content.join('\n'),
    '/Shading << /Axial 5 0 R /Radial 6 0 R /Stitched 7 0 R >> /ColorSpace << /Spot [/Separation /Naranja /DeviceCMYK 8 0 R] >>',
    [
      [
        5,
        `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [40 600 555 800] /Function ${ramp('0.9 0.2 0.1', '0.1 0.3 0.8')} >>`,
      ],
      [
        6,
        `<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [297 470 0 297 470 260] /Extend [true true] /Function ${ramp('1 1 1', '0 0.4 0.2')} >>`,
      ],
      [
        7,
        `<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [40 0 555 0] /Function << /FunctionType 3 /Domain [0 1] /Bounds [0.5] /Encode [0 1 0 1] /Functions [${ramp('1 0.8 0', '0.6 0 0.4')} ${ramp('0.6 0 0.4', '0 0.2 0.3')}] >> >>`,
      ],
      [
        8,
        compressed(
          '{ dup 0 mul exch dup 0.6 mul exch dup 0.9 mul exch 0 mul }',
          '/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1 0 1]',
        ),
      ],
    ],
  );
}

function heavyDocument(): Uint8Array {
  const random = seeded(6);
  const labels: string[] = ['0 g'];
  for (let label = 0; label < 1500; label += 1) {
    const x = MARGIN + random() * (PAGE_WIDTH - 3 * MARGIN);
    const y = MARGIN + random() * (PAGE_HEIGHT - 2 * MARGIN);
    labels.push(`BT /H 6 Tf ${number(x)} ${number(y)} Td (${sentence(random, 3)}) Tj ET`);
  }
  return singlePage(
    `${vectorContent(random, 20_000)}\n${labels.join('\n')}`,
    '/Font << /H 5 0 R >>',
    [[5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>']],
  );
}

function postscriptDocument(): Uint8Array {
  return singlePage('/Sh sh', '/Shading << /Sh 5 0 R >>', [
    [
      5,
      `<< /ShadingType 1 /ColorSpace /DeviceRGB /Matrix [${POSTSCRIPT_SIDE} 0 0 ${POSTSCRIPT_SIDE} 160 300] /Function 6 0 R >>`,
    ],
    [6, compressed(POSTSCRIPT_PROGRAM, '/FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1]')],
  ]);
}

export function buildCorpus(): readonly CorpusDocument[] {
  return [
    { name: 'texto', set: 'normal', bytes: textDocument() },
    { name: 'vectorial', set: 'normal', bytes: vectorDocument() },
    { name: 'escaneo', set: 'normal', bytes: scanDocument() },
    { name: 'transparencia', set: 'normal', bytes: transparencyDocument() },
    { name: 'degradado', set: 'normal', bytes: gradientDocument() },
    { name: 'pesada', set: 'normal', bytes: heavyDocument() },
    { name: 'postscript', set: 'postscript', bytes: postscriptDocument() },
  ];
}
