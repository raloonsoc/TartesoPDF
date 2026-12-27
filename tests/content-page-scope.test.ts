import { expect, test } from 'bun:test';
import { pageScope, runWithCmykConversion, usesDirectCmyk } from '../src/content/page-scope.ts';
import { CosDocument } from '../src/cos/document.ts';
import { buildClassicPdf } from './pdf-builder.ts';

function openEmptyDocument(): CosDocument {
  const objects = new Map([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [] /Count 0 >>'],
  ]);
  return CosDocument.open(buildClassicPdf(objects, '/Root 1 0 R'));
}

test('sin una página en curso, la conversión pedida se respeta y no queda activa', () => {
  const document = openEmptyDocument();
  const seen: boolean[] = [];

  runWithCmykConversion(document, true, () => {
    seen.push(usesDirectCmyk(document));
    runWithCmykConversion(document, false, () => seen.push(usesDirectCmyk(document)));
    seen.push(usesDirectCmyk(document));
  });

  expect(seen).toEqual([true, false, true]);
  expect(usesDirectCmyk(document)).toBe(false);
  expect(pageScope(document)).toBe(document);
});

test('sin una página en curso, cada conversión conserva su propio ámbito de caché', () => {
  const document = openEmptyDocument();
  const scopes: object[] = [];

  for (let round = 0; round < 2; round++) {
    runWithCmykConversion(document, true, () => scopes.push(pageScope(document)));
  }

  expect(scopes[0]).toBe(scopes[1] ?? document);
  expect(scopes[0]).not.toBe(document);
});
