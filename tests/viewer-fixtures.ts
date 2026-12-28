import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

const encoder = new TextEncoder();

export function buildViewerPagesPdf(pages: readonly string[]): Uint8Array {
  const objects = new Map<number, PdfFixture>();
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>');
  const kids: string[] = [];
  let next = 3;
  for (const content of pages) {
    const pageNumber = next++;
    const contentNumber = next++;
    objects.set(
      pageNumber,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /Resources << >> /Contents ${contentNumber} 0 R >>`,
    );
    objects.set(contentNumber, { dictionary: '', data: encoder.encode(content) });
    kids.push(`${pageNumber} 0 R`);
  }
  objects.set(2, `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages.length} >>`);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

export function buildTwoPageColorsPdf(): Uint8Array {
  return buildViewerPagesPdf(['1 0 0 rg 0 0 200 300 re f', '0 0 1 rg 0 0 200 300 re f']);
}

export function buildSlowAndFastPdf(shapes = 20_000): Uint8Array {
  const parts = ['0 g'];
  for (let index = 0; index < shapes; index += 1) {
    const x = 10 + ((index * 37) % 175);
    const y = 10 + ((index * 53) % 275);
    parts.push(`${x} ${y} 4 4 re f`);
  }
  return buildViewerPagesPdf([parts.join('\n'), '0 0 1 rg 0 0 200 300 re f']);
}

export function buildGeometricPagePdf(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 300] /CropBox [10 20 110 70] /Rotate 90 /UserUnit 2 /Resources << >> >>',
      ],
    ]),
    '/Root 1 0 R',
  );
}
