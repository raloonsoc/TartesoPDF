import { expect, test } from 'bun:test';
import {
  AppearanceBuilder,
  createGenerationBudget,
  MAX_PAGE_APPEARANCE_BYTES,
} from '../src/content/generated-appearance.ts';
import { FIELD_RECT, fieldPage, textField, textOf } from './field-fixtures.ts';
import { openPage, renderSpec } from './page-fixtures.ts';

test('un valor desmesurado se corta con aviso', () => {
  const spec = fieldPage({
    widget: textField('', '12 0 R'),
    objects: [[12, { dictionary: '', data: new Uint8Array(40_000).fill(65) }]],
  });
  expect(renderSpec(spec).problems.join()).toContain('caracteres');
  expect(openPage(spec).pageText(0).glyphs.length).toBe(32_768);
});

test('un número desmesurado de opciones se corta con aviso', () => {
  const widget = `/FT /Ch /Rect ${FIELD_RECT} /DA (/F 10 Tf 0 g) /Opt [${'(a) '.repeat(10_001)}]`;
  expect(renderSpec(fieldPage({ widget })).problems.join()).toContain('opciones');
});

test('un campo roto solo cuesta ese campo', () => {
  const broken = '<< /Subtype /Widget /FT /Tx /Rect [10 40 90 60] /DA (/F 10 Tf) /V 13 0 R >>';
  const spec = fieldPage({
    widget: textField(),
    objects: [
      [12, broken],
      [13, { dictionary: '/Filter /FlateDecode', data: Uint8Array.of(1, 2, 3) }],
    ],
  });
  const both = { ...spec, page: '/Annots [12 0 R 10 0 R]' };
  expect(
    openPage(both)
      .pageText(0)
      .glyphs.map((glyph) => glyph.text),
  ).toEqual(['A', 'B']);
  expect(renderSpec(both).problems.length).toBeGreaterThan(0);
});

test('lo generado por cada apariencia y por página está acotado', () => {
  const line = 'x'.repeat(1000);
  const single = new AppearanceBuilder(createGenerationBudget());
  expect(() => {
    for (let index = 0; index < 2000; index += 1) single.write(line);
  }).toThrow('apariencia generada');
  const budget = createGenerationBudget();
  expect(() => {
    for (let index = 0; index < 2 * (MAX_PAGE_APPEARANCE_BYTES / line.length); index += 1) {
      new AppearanceBuilder(budget).write(line);
    }
  }).toThrow('apariencias de la página');
});

test('el texto de un campo dañado sigue siendo el del resto', () => {
  expect(textOf({ widget: textField('/MK 5 /BS 7 /Border (x)') })).toBe('AB');
});
