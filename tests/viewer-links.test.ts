import { describe, expect, test } from 'bun:test';
import { openDocument, PageError } from '../src/render/open-document.ts';
import { applyLinkDestination } from '../viewer/client/link-destination.ts';
import {
  activateLink,
  type LinkDestination,
  linkDisplayRect,
  openExternalUrl,
  parseOutlinePayload,
  parsePageLinksPayload,
  parsePageLinksResponse,
  planLinkAction,
} from '../viewer/client/links-model.ts';
import type { PageGeometry } from '../viewer/client/page-geometry.ts';
import { createViewerServer } from '../viewer/server.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

function navigationPdf(): Uint8Array {
  const objects = new Map<number, PdfFixture>([
    [
      1,
      '<< /Type /Catalog /Pages 2 0 R /Outlines 20 0 R /Names << /Dests 30 0 R >> /Dests << /legado [4 0 R /Fit] >> >>',
    ],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>'],
    [
      3,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [11 0 R 12 0 R 13 0 R 14 0 R 15 0 R 16 0 R 17 0 R 18 0 R 19 0 R] >>',
    ],
    [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    [11, '<< /Type /Annot /Subtype /Link /Rect [10 10 100 30] /Dest [4 0 R /XYZ 20 360 null] >>'],
    [
      12,
      '<< /Type /Annot /Subtype /Link /Rect [10 40 100 60] /A << /S /URI /URI (https://example.com/doc?a=1) >> >>',
    ],
    [13, '<< /Type /Annot /Subtype /Link /Rect [10 70 100 90] /A << /S /Launch /F (cmd.exe) >> >>'],
    [14, '<< /Type /Annot /Subtype /Link /Rect [10 100 100 120] /Dest (nombrado) >>'],
    [15, '<< /Type /Annot /Subtype /Link /Rect [10 130 100 150] /Dest /legado >>'],
    [
      16,
      '<< /Type /Annot /Subtype /Link /Rect [10 160 100 180] /A << /S /URI /URI (javascript:alert(1)) >> >>',
    ],
    [
      17,
      '<< /Type /Annot /Subtype /Link /Rect [10 190 100 210] /A << /S /URI /URI (file:///etc/passwd) >> >>',
    ],
    [18, '<< /Type /Annot /Subtype /Link /Rect [10 220 100 240] /Dest (cicloA) >>'],
    [19, '<< /Type /Annot /Subtype /Link /Rect [10 250 100 270] /Dest (alias) >>'],
    [20, '<< /Type /Outlines /First 21 0 R /Last 23 0 R /Count 4 >>'],
    [
      21,
      '<< /Title (Capitulo 1) /Parent 20 0 R /Next 22 0 R /First 24 0 R /Dest [4 0 R /XYZ 30 380 0] >>',
    ],
    [
      22,
      '<< /Title <FEFF00430061007000ED00740075006C006F00200032> /Parent 20 0 R /Prev 21 0 R /Next 23 0 R /A << /S /GoTo /D [5 0 R /Fit] >> >>',
    ],
    [
      23,
      '<< /Title (Lanzar algo) /Parent 20 0 R /Prev 22 0 R /Next 21 0 R /A << /S /Launch /F (malo.exe) >> >>',
    ],
    [24, '<< /Title (Seccion 1.1) /Parent 21 0 R /Dest (nombrado) >>'],
    [30, '<< /Kids [31 0 R 32 0 R] >>'],
    [31, '<< /Names [(nombrado) [5 0 R /FitH 300] (cicloA) (cicloB)] >>'],
    [32, '<< /Names [(cicloB) (cicloA) (alias) (nombrado)] >>'],
  ]);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

const LONG_ACTION_NAME = 'AccionMaliciosa'.repeat(40);

function reviewPdf(): Uint8Array {
  const annotations = Array.from({ length: 14 }, (_, index) => `${11 + index} 0 R`).join(' ');
  const objects = new Map<number, PdfFixture>([
    [
      1,
      '<< /Type /Catalog /Pages 2 0 R /Names << /Dests 30 0 R >> ' +
        '/Dests << /x [6 0 R /Fit] /legado [5 0 R /Fit] >> >>',
    ],
    [2, '<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >>'],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [${annotations}] >>`],
    [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    [5, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    [6, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    [
      30,
      '<< /Names [(x) [4 0 R /Fit] (x ) [5 0 R /Fit] (legado) [4 0 R /Fit] ' +
        '(fitH) [4 0 R /FitH 120] (fitV) [5 0 R /FitV 15] ' +
        '(fitR) [6 0 R /FitR 10 20 80 90] (zoom) [4 0 R /XYZ 10 20 2]] >>',
    ],
    [11, '<< /Type /Annot /Subtype /Link /Rect [10 10 50 20] /F 2 /Dest (x) >>'],
    [12, '<< /Type /Annot /Subtype /Link /Rect [10 30 50 40] /F 32 /Dest (x) >>'],
    [13, '<< /Type /Annot /Subtype /Link /Rect [10 50 50 60] /F 4 /Dest (x) >>'],
    [14, '<< /Type /Annot /Subtype /Link /Rect [10 70 50 80] /Dest (x) >>'],
    [15, '<< /Type /Annot /Subtype /Link /Rect [10 90 50 100] /Dest /x >>'],
    [16, '<< /Type /Annot /Subtype /Link /Rect [10 110 50 120] /Dest (x ) >>'],
    [17, '<< /Type /Annot /Subtype /Link /Rect [10 130 50 140] /Dest /legado >>'],
    [18, '<< /Type /Annot /Subtype /Link /Rect [10 150 50 160] /Dest (legado) >>'],
    [19, '<< /Type /Annot /Subtype /Link /Rect [10 170 50 180] /Dest (fitH) >>'],
    [20, '<< /Type /Annot /Subtype /Link /Rect [10 190 50 200] /Dest (fitV) >>'],
    [21, '<< /Type /Annot /Subtype /Link /Rect [10 210 50 220] /Dest (fitR) >>'],
    [22, '<< /Type /Annot /Subtype /Link /Rect [10 230 50 240] /Dest (zoom) >>'],
    [
      23,
      '<< /Type /Annot /Subtype /Link /Rect [10 260 100 300] ' +
        '/QuadPoints [10 290 60 290 10 280 60 280 10 270 60 270 10 260 60 260] ' +
        '/Dest (x) >>',
    ],
    [
      24,
      `<< /Type /Annot /Subtype /Link /Rect [10 320 50 330] /A << /S /${LONG_ACTION_NAME} >> >>`,
    ],
  ]);
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function optionalContentPdf(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [
        1,
        '<< /Type /Catalog /Pages 2 0 R ' +
          '/OCProperties << /OCGs [30 0 R 31 0 R] /D << /OFF [30 0 R] >> >> >>',
      ],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [
        3,
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] ' +
          '/Annots [11 0 R 12 0 R 13 0 R 14 0 R] >>',
      ],
      [30, '<< /Type /OCG /Name (oculto) >>'],
      [31, '<< /Type /OCG /Name (visible) >>'],
      [32, '<< /Type /OCMD /OCGs [30 0 R] /P /AllOn >>'],
      [11, '<< /Type /Annot /Subtype /Link /Rect [10 10 50 20] /OC 30 0 R /Dest [3 0 R /Fit] >>'],
      [12, '<< /Type /Annot /Subtype /Link /Rect [10 30 50 40] /OC 31 0 R /Dest [3 0 R /Fit] >>'],
      [13, '<< /Type /Annot /Subtype /Link /Rect [10 50 50 60] /OC 32 0 R /Dest [3 0 R /Fit] >>'],
      [14, '<< /Type /Annot /Subtype /Link /Rect [10 70 50 80] /Dest [3 0 R /Fit] >>'],
    ]),
    '/Root 1 0 R',
  );
}

function obliqueQuadPdf(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [11 0 R] >>'],
      [
        11,
        '<< /Type /Annot /Subtype /Link /Rect [10 10 70 50] ' +
          '/QuadPoints [10 20 60 40 10 10 60 30] /Dest [3 0 R /Fit] >>',
      ],
    ]),
    '/Root 1 0 R',
  );
}

function clippedQuadPdf(): Uint8Array {
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [11 0 R] >>'],
      [
        11,
        '<< /Type /Annot /Subtype /Link /Rect [1 1 2 2] ' +
          '/QuadPoints [10 20 60 20 10 10 60 10] /Dest [3 0 R /Fit] >>',
      ],
    ]),
    '/Root 1 0 R',
  );
}

function manyLinksPdf(count = 2001): Uint8Array {
  const references: string[] = [];
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
  ]);
  for (let index = 0; index < count; index += 1) {
    const number = 11 + index;
    references.push(`${number} 0 R`);
    objects.set(number, '<< /Type /Annot /Subtype /Link /Rect [1 1 2 2] /Dest [3 0 R /Fit] >>');
  }
  objects.set(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [${references.join(' ')}] >>`,
  );
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function overfullAnnotationsPdf(): Uint8Array {
  const annotations = Array.from({ length: 10_001 }, () => '11 0 R').join(' ');
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [${annotations}] >>`],
      [11, '<< /Type /Annot /Subtype /Text /Rect [10 10 50 20] >>'],
    ]),
    '/Root 1 0 R',
  );
}

function overfullQuadsPdf(degenerate: boolean): Uint8Array {
  const quad = degenerate ? '0 0 0 0 0 0 0 0' : '10 10 20 10 10 20 20 20';
  const quads = Array.from({ length: 257 }, () => quad).join(' ');
  const rect = degenerate ? '' : '/Rect [0 0 30 30] ';
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [11 0 R] >>'],
      [11, `<< /Type /Annot /Subtype /Link ${rect}/QuadPoints [${quads}] /Dest [3 0 R /Fit] >>`],
    ]),
    '/Root 1 0 R',
  );
}

function longUriLinksPdf(count = 300): Uint8Array {
  const uri = `https://example.com/${'a'.repeat(1900)}`;
  const references: string[] = [];
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
  ]);
  for (let index = 0; index < count; index += 1) {
    const number = 11 + index;
    references.push(`${number} 0 R`);
    objects.set(
      number,
      `<< /Type /Annot /Subtype /Link /Rect [1 1 2 2] /A << /S /URI /URI (${uri}) >> >>`,
    );
  }
  objects.set(
    3,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [${references.join(' ')}] >>`,
  );
  return buildClassicPdf(objects, '/Root 1 0 R');
}

function longTitlePdf(): Uint8Array {
  const title = 'A'.repeat(8192);
  return buildClassicPdf(
    new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 20 0 R >>'],
      [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
      [20, '<< /Type /Outlines /First 21 0 R /Last 21 0 R /Count 1 >>'],
      [21, `<< /Title (${title}) /Parent 20 0 R /Dest [3 0 R /Fit] >>`],
    ]),
    '/Root 1 0 R',
  );
}

function hugeOutlinePdf(count = 400): Uint8Array {
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R /Outlines 20 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
    [20, `<< /Type /Outlines /First 21 0 R /Last ${20 + count} 0 R /Count ${count} >>`],
  ]);
  const title = 'T'.repeat(1000);
  for (let index = 0; index < count; index += 1) {
    const number = 21 + index;
    const next = index + 1 < count ? ` /Next ${number + 1} 0 R` : '';
    const previous = index > 0 ? ` /Prev ${number - 1} 0 R` : '';
    objects.set(
      number,
      `<< /Title (${title}) /Parent 20 0 R${next}${previous} /Dest [3 0 R /Fit] >>`,
    );
  }
  return buildClassicPdf(objects, '/Root 1 0 R');
}

describe('API de enlaces, destinos con nombre e índice', () => {
  test('lee enlaces internos, web con confirmación y rechaza lanzamientos', () => {
    const document = openDocument(navigationPdf());
    const links = document.pageLinks(0);
    expect(links).toHaveLength(9);
    const at = (bottom: number) => {
      const link = links.find((item) => item.rect.bottom === bottom);
      if (link === undefined) throw new Error(`Falta enlace con base ${bottom}`);
      return link;
    };
    expect(at(10).rect).toEqual({ left: 10, bottom: 10, right: 100, top: 30 });
    expect(at(10).target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 1, left: 20, top: 360, zoom: undefined },
    });
    expect(at(40).target).toEqual({ kind: 'web', uri: 'https://example.com/doc?a=1' });
    expect(at(70).target.kind).toBe('unsupported');
    expect(at(100).target).toEqual({
      kind: 'internal',
      destination: {
        pageIndex: 2,
        left: undefined,
        top: 300,
        zoom: undefined,
        kind: 'FitH',
      },
    });
    expect(at(130).target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 1, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(160).target.kind).toBe('unsupported');
    expect(at(190).target.kind).toBe('unsupported');
    expect(at(220).target.kind).toBe('unsupported');
    expect(at(250).target).toEqual({
      kind: 'internal',
      destination: {
        pageIndex: 2,
        left: undefined,
        top: 300,
        zoom: undefined,
        kind: 'FitH',
      },
    });
    expect(document.pageLinks(1)).toEqual([]);
    expect(() => document.pageLinks(9)).toThrow(PageError);
  });

  test('separa /Dests de /Names, oculta enlaces ocultos y respeta QuadPoints', () => {
    const document = openDocument(reviewPdf());
    const links = document.pageLinks(0);
    const at = (bottom: number) => links.find((link) => link.rect.bottom === bottom);
    expect(at(10)).toBeUndefined();
    expect(at(30)).toBeUndefined();
    expect(at(50)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 1, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(70)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 1, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(90)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 3, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(110)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 2, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(130)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 2, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(150)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 1, left: undefined, top: undefined, zoom: undefined },
    });
    expect(at(170)?.target).toEqual({
      kind: 'internal',
      destination: {
        pageIndex: 1,
        left: undefined,
        top: 120,
        zoom: undefined,
        kind: 'FitH',
      },
    });
    expect(at(190)?.target).toEqual({
      kind: 'internal',
      destination: {
        pageIndex: 2,
        left: 15,
        top: undefined,
        zoom: undefined,
        kind: 'FitV',
      },
    });
    expect(at(210)?.target).toEqual({
      kind: 'internal',
      destination: {
        pageIndex: 3,
        left: 10,
        top: 90,
        zoom: undefined,
        kind: 'FitR',
        right: 80,
        bottom: 20,
      },
    });
    expect(at(230)?.target).toEqual({
      kind: 'internal',
      destination: { pageIndex: 1, left: 10, top: 20, zoom: 2 },
    });
    const quads = links.filter(
      (link) =>
        link.rect.left === 10 &&
        link.rect.right === 60 &&
        link.rect.top >= 260 &&
        link.rect.top <= 290,
    );
    expect(quads.map((link) => link.rect)).toEqual([
      { left: 10, bottom: 280, right: 60, top: 290 },
      { left: 10, bottom: 260, right: 60, top: 270 },
    ]);
    const longAction = at(320);
    expect(longAction?.target).toEqual({ kind: 'unsupported', reason: 'Acción no permitida' });
    if (longAction?.target.kind === 'unsupported') {
      expect(longAction.target.reason).not.toContain('AccionMaliciosa');
      expect(longAction.target.reason.length).toBeLessThan(80);
    }
  });

  test('las entradas inválidas agotan el cupo de destinos antes de resolverlos', () => {
    const invalid = '() [4 0 R /Fit] '.repeat(8192);
    const objects = new Map<number, PdfFixture>([
      [1, '<< /Type /Catalog /Pages 2 0 R /Names << /Dests 30 0 R >> >>'],
      [2, '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>'],
      [3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Annots [11 0 R] >>'],
      [4, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] >>'],
      [11, '<< /Type /Annot /Subtype /Link /Rect [10 10 50 20] /Dest (objetivo) >>'],
      [30, `<< /Names [${invalid}(objetivo) [4 0 R /Fit]] >>`],
    ]);
    const document = openDocument(buildClassicPdf(objects, '/Root 1 0 R'));
    const links = document.pageLinks(0);
    expect(links[0]?.target).toEqual({
      kind: 'unsupported',
      reason: 'Destino interno no válido',
    });
  });

  test('omite enlaces de contenido opcional oculto', () => {
    const document = openDocument(optionalContentPdf());
    const links = document.pageLinks(0);
    expect(links.map((link) => link.rect.bottom)).toEqual([30, 70]);
  });

  test('conserva los cuatro vértices de un QuadPoints oblicuo', () => {
    const document = openDocument(obliqueQuadPdf());
    const links = document.pageLinks(0);
    expect(links).toHaveLength(1);
    const link = links[0];
    if (link === undefined) throw new Error('Falta el enlace');
    expect(link.rect).toEqual({ left: 10, bottom: 10, right: 60, top: 40 });
    expect(link.quad).toEqual([
      { x: 10, y: 20 },
      { x: 60, y: 40 },
      { x: 10, y: 10 },
      { x: 60, y: 30 },
    ]);
    const parsed = parsePageLinksResponse({ links: [link] });
    expect(parsed[0]?.quad).toEqual(link.quad);
  });

  test('descarta QuadPoints que no caben en /Rect y usa el rectángulo', () => {
    const document = openDocument(clippedQuadPdf());
    const links = document.pageLinks(0);
    expect(links).toHaveLength(1);
    const link = links[0];
    if (link === undefined) throw new Error('Falta el enlace');
    expect(link.rect).toEqual({ left: 1, bottom: 1, right: 2, top: 2 });
    expect(link.quad).toBeUndefined();
  });

  test('marca el truncado al superar 2000 enlaces en una página', () => {
    const document = openDocument(manyLinksPdf());
    const result = document.pageLinksWithStatus(0);
    expect(result.links).toHaveLength(2000);
    expect(result.truncated).toBe(true);
    expect(document.pageLinks(0)).toHaveLength(2000);
  });

  test('propaga el truncado al recortar Annots y QuadPoints aunque no devuelva enlaces', () => {
    const annotationsDocument = openDocument(overfullAnnotationsPdf());
    const annotations = annotationsDocument.pageLinksWithStatus(0);
    expect(annotations.links).toEqual([]);
    expect(annotations.truncated).toBe(true);

    const degenerate = openDocument(overfullQuadsPdf(true)).pageLinksWithStatus(0);
    expect(degenerate.links).toEqual([]);
    expect(degenerate.truncated).toBe(true);

    const valid = openDocument(overfullQuadsPdf(false)).pageLinksWithStatus(0);
    expect(valid.links).toHaveLength(256);
    expect(valid.truncated).toBe(true);
  });

  test('limita el título del índice antes de limpiarlo', () => {
    const document = openDocument(longTitlePdf());
    const outline = document.outline();
    expect(outline).toHaveLength(1);
    expect(outline[0]?.title).toBe('A'.repeat(1024));
  });

  test('recorre el índice con hijos y corta el ciclo de hermanos', () => {
    const document = openDocument(navigationPdf());
    const outline = document.outline();
    expect(outline).toHaveLength(3);
    const first = outline[0];
    const second = outline[1];
    const third = outline[2];
    if (first === undefined || second === undefined || third === undefined) {
      throw new Error('Falta el índice');
    }
    expect(first.title).toBe('Capitulo 1');
    expect(first.destination).toEqual({
      pageIndex: 1,
      left: 30,
      top: 380,
      zoom: 0,
    });
    expect(first.children).toHaveLength(1);
    expect(first.children[0]?.title).toBe('Seccion 1.1');
    expect(first.children[0]?.destination).toEqual({
      pageIndex: 2,
      left: undefined,
      top: 300,
      zoom: undefined,
      kind: 'FitH',
    });
    expect(second.title).toBe('Capítulo 2');
    expect(second.destination).toEqual({
      pageIndex: 2,
      left: undefined,
      top: undefined,
      zoom: undefined,
    });
    expect(third.title).toBe('Lanzar algo');
    expect(third.destination).toBeUndefined();
    expect(third.children).toEqual([]);
  });
});

describe('política de enlaces y rutas del visor', () => {
  test('un enlace interno navega, uno web pide confirmación y uno de lanzar no hace nada', () => {
    const calls: {
      readonly navigates: LinkDestination[];
      readonly confirmations: string[];
      readonly opened: string[];
    } = { navigates: [], confirmations: [], opened: [] };
    const effectsFalse = {
      navigate(destination: LinkDestination) {
        calls.navigates.push(destination);
      },
      confirm(uri: string) {
        calls.confirmations.push(uri);
        return false;
      },
      openExternal(uri: string) {
        calls.opened.push(uri);
      },
    };
    const internalTarget = {
      kind: 'internal' as const,
      destination: { pageIndex: 1, left: 10, top: undefined, zoom: undefined },
    };
    expect(activateLink(internalTarget, effectsFalse).kind).toBe('navigate');
    expect(calls.navigates).toEqual([internalTarget.destination]);
    expect(calls.confirmations).toEqual([]);
    expect(calls.opened).toEqual([]);

    const webTarget = { kind: 'web' as const, uri: 'https://example.com/a' };
    const webPlan = activateLink(webTarget, effectsFalse);
    expect(webPlan.kind).toBe('confirm-web');
    expect(calls.confirmations).toEqual(['https://example.com/a']);
    expect(calls.opened).toEqual([]);

    const effectsTrue = {
      ...effectsFalse,
      confirm(uri: string) {
        calls.confirmations.push(uri);
        return true;
      },
    };
    activateLink(webTarget, effectsTrue);
    expect(calls.opened).toEqual(['https://example.com/a']);

    const launchTarget = {
      kind: 'unsupported' as const,
      reason: 'No se permite lanzar programas',
    };
    const before = {
      navigates: calls.navigates.length,
      confirmations: calls.confirmations.length,
      opened: calls.opened.length,
    };
    const launchPlan = activateLink(launchTarget, effectsTrue);
    expect(launchPlan.kind).toBe('ignored');
    expect(calls.navigates.length).toBe(before.navigates);
    expect(calls.confirmations.length).toBe(before.confirmations);
    expect(calls.opened.length).toBe(before.opened);

    const dangerous = planLinkAction({ kind: 'web', uri: 'javascript:alert(1)' });
    expect(dangerous.kind).toBe('ignored');
    expect(planLinkAction({ kind: 'web', uri: 'file:///etc/passwd' }).kind).toBe('ignored');
    expect(planLinkAction({ kind: 'web', uri: 'https://usuario:clave@example.com' }).kind).toBe(
      'ignored',
    );
  });

  test('abre una sola ventana tras confirmar aunque devuelva null por noopener', () => {
    const calls: string[] = [];
    openExternalUrl('https://example.com/a', (url, target, features) => {
      calls.push(`${url}|${target}|${features}`);
      return null;
    });
    expect(calls).toEqual(['https://example.com/a|_blank|noopener,noreferrer']);
    openExternalUrl('javascript:alert(1)', (url) => {
      calls.push(url);
      return null;
    });
    expect(calls).toHaveLength(1);
  });

  test('el cliente conserva el tipo y el rectángulo de los destinos', () => {
    const parsed = parsePageLinksResponse({
      links: [
        {
          rect: { left: 0, bottom: 0, right: 10, top: 10 },
          target: {
            kind: 'internal',
            destination: {
              pageIndex: 1,
              left: 10,
              top: 90,
              zoom: null,
              kind: 'FitR',
              right: 80,
              bottom: 20,
            },
          },
        },
      ],
    });
    expect(parsed[0]?.target).toEqual({
      kind: 'internal',
      destination: {
        pageIndex: 1,
        left: 10,
        top: 90,
        zoom: undefined,
        kind: 'FitR',
        right: 80,
        bottom: 20,
      },
    });
  });

  test('el cliente conserva el aviso de truncado y limita a 2000 enlaces', () => {
    const link = {
      rect: { left: 0, bottom: 0, right: 10, top: 10 },
      target: { kind: 'internal', destination: { pageIndex: 0 } },
    };
    const flagged = parsePageLinksPayload({ links: [link], truncated: true });
    expect(flagged.links).toHaveLength(1);
    expect(flagged.truncated).toBe(true);
    const oversized = parsePageLinksPayload({
      links: Array.from({ length: 2001 }, () => link),
      truncated: false,
    });
    expect(oversized.links).toHaveLength(2000);
    expect(oversized.truncated).toBe(true);
  });

  test('un destino /XYZ null 700 null conserva el desplazamiento horizontal con zoom 2', () => {
    const geometry: PageGeometry = {
      cropBox: { left: 0, bottom: 0, right: 300, top: 400 },
      rotation: 0,
      userUnit: 1,
    };
    const stage = { scrollLeft: 180, scrollTop: 40, clientWidth: 800, clientHeight: 600 };
    let zoom = 2;
    const calls: string[] = [];
    const viewer = {
      getPageGeometry: () => geometry,
      getPageMetrics: () => undefined,
      getZoom: () => zoom,
      getStage: () => stage,
      setZoom: (next: number) => {
        calls.push(`zoom:${next}`);
        zoom = next;
      },
      fitWidth: () => {
        calls.push('fitWidth');
      },
      fitPage: () => {
        calls.push('fitPage');
      },
      scrollToPage: () => {
        calls.push('page');
        stage.scrollLeft = 0;
        stage.scrollTop = 0;
      },
      scrollToPagePoint: (_page: number, x: number, y: number, alignment?: string) => {
        calls.push(`point:${x}:${y}:${alignment ?? ''}`);
        stage.scrollLeft = x;
        stage.scrollTop = y;
      },
    };
    applyLinkDestination(viewer, {
      pageIndex: 1,
      left: undefined,
      top: 700,
      zoom: undefined,
    });
    expect(stage.scrollLeft).toBe(180);
    expect(stage.scrollTop).toBe(700);
    expect(zoom).toBe(2);
    expect(calls.some((call) => call.startsWith('point:'))).toBe(true);

    applyLinkDestination(viewer, {
      pageIndex: 1,
      left: 42,
      top: 700,
      zoom: undefined,
    });
    expect(stage.scrollLeft).toBe(42);
    expect(stage.scrollTop).toBe(700);

    stage.scrollLeft = 180;
    stage.scrollTop = 40;
    zoom = 1;
    applyLinkDestination(viewer, {
      pageIndex: 1,
      left: undefined,
      top: 700,
      zoom: 2,
    });
    expect(zoom).toBe(2);
    expect(stage.scrollLeft).toBe(180);
    expect(stage.scrollTop).toBe(700);

    applyLinkDestination(viewer, { pageIndex: 2, left: 42, top: undefined, zoom: undefined });
    expect(stage.scrollLeft).toBe(42);
    expect(stage.scrollTop).toBe(geometry.cropBox.top);
    stage.scrollTop = 90;
    applyLinkDestination(viewer, { pageIndex: 3, left: undefined, top: undefined, zoom: 2 });
    expect(stage.scrollLeft).toBe(42);
    expect(stage.scrollTop).toBe(0);
  });

  test('coloca los enlaces con CropBox, rotación y UserUnit', () => {
    const geometry: PageGeometry = {
      cropBox: { left: 10, bottom: 20, right: 110, top: 70 },
      rotation: 90,
      userUnit: 2,
    };
    const rotated = linkDisplayRect(geometry, {
      left: 20,
      bottom: 30,
      right: 60,
      top: 50,
    });
    expect(rotated.left).toBeCloseTo(0.2, 5);
    expect(rotated.top).toBeCloseTo(0.1, 5);
    expect(rotated.right).toBeCloseTo(0.6, 5);
    expect(rotated.bottom).toBeCloseTo(0.5, 5);
    const unrotated = linkDisplayRect(
      { cropBox: { left: 0, bottom: 0, right: 100, top: 50 }, rotation: 0, userUnit: 3 },
      { left: 50, bottom: 20, right: 60, top: 25 },
    );
    expect(unrotated.left).toBeCloseTo(0.5, 5);
    expect(unrotated.top).toBeCloseTo(0.5, 5);
    expect(unrotated.right).toBeCloseTo(0.6, 5);
    expect(unrotated.bottom).toBeCloseTo(0.6, 5);
  });

  test('el servidor sirve enlaces e índice bajo token y el cliente los valida', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: navigationPdf(),
      });
      expect(upload.status).toBe(200);
      const summary = (await upload.json()) as { id: string };
      const unauthorized = await fetch(`${server.origin}/api/documents/${summary.id}/links/0`);
      expect(unauthorized.status).toBe(401);
      const linksResponse = await fetch(`${server.origin}/api/documents/${summary.id}/links/0`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(linksResponse.status).toBe(200);
      const links = parsePageLinksResponse(await linksResponse.json());
      expect(links).toHaveLength(9);
      const web = links.find((link) => link.target.kind === 'web');
      const launch = links.find(
        (link) => link.target.kind === 'unsupported' && link.rect.bottom === 70,
      );
      expect(web).toBeDefined();
      expect(launch).toBeDefined();
      if (web === undefined || launch === undefined) return;
      const calls: string[] = [];
      const effects = {
        navigate() {
          calls.push('navigate');
        },
        confirm(uri: string) {
          calls.push(`confirm:${uri}`);
          return false;
        },
        openExternal(uri: string) {
          calls.push(`open:${uri}`);
        },
      };
      expect(activateLink(launch.target, effects).kind).toBe('ignored');
      expect(calls).toEqual([]);
      expect(activateLink(web.target, effects).kind).toBe('confirm-web');
      expect(calls).toEqual(['confirm:https://example.com/doc?a=1']);

      const internal = links.find((link) => link.rect.bottom === 10);
      if (internal === undefined) throw new Error('Falta enlace interno');
      expect(planLinkAction(internal.target)).toEqual({
        kind: 'navigate',
        destination: { pageIndex: 1, left: 20, top: 360, zoom: undefined },
      });

      const outlineResponse = await fetch(`${server.origin}/api/documents/${summary.id}/outline`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(outlineResponse.status).toBe(200);
      const outlinePayload = parseOutlinePayload(await outlineResponse.json());
      expect(outlinePayload.truncated).toBe(false);
      const outline = outlinePayload.entries;
      expect(outline).toHaveLength(3);
      expect(outline[1]?.title).toBe('Capítulo 2');
      expect(outline[0]?.children[0]?.title).toBe('Seccion 1.1');
      const hugeUpload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: hugeOutlinePdf(),
      });
      expect(hugeUpload.status).toBe(200);
      const hugeSummary = (await hugeUpload.json()) as { id: string };
      const hugeResponse = await fetch(`${server.origin}/api/documents/${hugeSummary.id}/outline`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(hugeResponse.status).toBe(200);
      const hugeText = await hugeResponse.text();
      expect(new TextEncoder().encode(hugeText).byteLength).toBeLessThanOrEqual(256 * 1024);
      const hugePayload = parseOutlinePayload(JSON.parse(hugeText) as unknown);
      expect(hugePayload.truncated).toBe(true);
      expect(hugePayload.entries.length).toBeGreaterThan(0);
      expect(hugePayload.entries.length).toBeLessThan(400);
      const missing = await fetch(`${server.origin}/api/documents/${summary.id}/links/9`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(missing.status).toBe(404);
      const reviewUpload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: reviewPdf(),
      });
      expect(reviewUpload.status).toBe(200);
      const reviewSummary = (await reviewUpload.json()) as { id: string };
      const reviewResponse = await fetch(
        `${server.origin}/api/documents/${reviewSummary.id}/links/0`,
        { headers: { 'X-Tarteso-Token': server.token } },
      );
      expect(reviewResponse.status).toBe(200);
      const reviewBody = await reviewResponse.text();
      expect(reviewBody.length).toBeLessThan(100_000);
      expect(reviewBody).not.toContain('AccionMaliciosa');
      const html = await (await fetch(`${server.origin}/`)).text();
      expect(html).toContain('/app/links-feature.ts');
      const script = await fetch(`${server.origin}/app/links-feature.ts`);
      expect(script.status).toBe(200);
      const style = await fetch(`${server.origin}/styles/links.css`);
      expect(style.status).toBe(200);
    } finally {
      server.stop();
    }
  });

  test('la ruta de enlaces conserva el prefijo máximo con URI largas y trunca', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const pdf = longUriLinksPdf();
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: pdf,
      });
      expect(upload.status).toBe(200);
      const summary = (await upload.json()) as { id: string };
      const response = await fetch(`${server.origin}/api/documents/${summary.id}/links/0`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(response.status).toBe(200);
      const raw = await response.text();
      const encoder = new TextEncoder();
      const bodyBytes = encoder.encode(raw).byteLength;
      expect(bodyBytes).toBeLessThanOrEqual(256 * 1024);
      const payload = parsePageLinksPayload(JSON.parse(raw) as unknown);
      expect(payload.truncated).toBe(true);
      const allLinks = openDocument(pdf).pageLinks(0);
      const prefix = '{"page":0,"links":[';
      const suffix = '],"truncated":true}';
      let used = encoder.encode(prefix).byteLength + encoder.encode(suffix).byteLength;
      let expected = 0;
      for (const link of allLinks) {
        const itemBytes = encoder.encode(JSON.stringify(link)).byteLength;
        const separator = expected > 0 ? 1 : 0;
        if (used + separator + itemBytes > 256 * 1024) break;
        used += separator + itemBytes;
        expected += 1;
      }
      expect(expected).toBeGreaterThan(100);
      expect(expected).toBeLessThan(allLinks.length);
      expect(payload.links).toHaveLength(expected);
      expect(bodyBytes).toBe(used);

      const annotationsUpload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: overfullAnnotationsPdf(),
      });
      const annotationsSummary = (await annotationsUpload.json()) as { id: string };
      const annotationsResponse = await fetch(
        `${server.origin}/api/documents/${annotationsSummary.id}/links/0`,
        { headers: { 'X-Tarteso-Token': server.token } },
      );
      const annotationsPayload = parsePageLinksPayload(await annotationsResponse.json());
      expect(annotationsPayload.links).toEqual([]);
      expect(annotationsPayload.truncated).toBe(true);
    } finally {
      server.stop();
    }
  }, 30_000);

  test('la ruta de enlaces conserva el truncado de la página en la respuesta', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      const upload = await fetch(`${server.origin}/api/documents`, {
        method: 'POST',
        headers: {
          'X-Tarteso-Token': server.token,
          Origin: server.origin,
          'Content-Type': 'application/pdf',
        },
        body: manyLinksPdf(),
      });
      expect(upload.status).toBe(200);
      const summary = (await upload.json()) as { id: string };
      const response = await fetch(`${server.origin}/api/documents/${summary.id}/links/0`, {
        headers: { 'X-Tarteso-Token': server.token },
      });
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(new TextEncoder().encode(body).byteLength).toBeLessThanOrEqual(256 * 1024);
      const payload = parsePageLinksPayload(JSON.parse(body) as unknown);
      expect(payload.links).toHaveLength(2000);
      expect(payload.truncated).toBe(true);
    } finally {
      server.stop();
    }
  });
});
