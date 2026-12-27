import { describe, expect, spyOn, test } from 'bun:test';
import type { DrawImage } from '../src/content/draw-target.ts';
import { createPageImageState, loadPageImage } from '../src/content/image-cache.ts';
import * as imageXobject from '../src/content/image-xobject.ts';
import { buildContentPage } from './content-fixtures.ts';

describe('caché de imágenes de la página', () => {
  test('una imagen copiada no vuelve a consultar la de origen', () => {
    const { document } = buildContentPage({
      contents: '',
      extraObjects: [
        [4, { dictionary: '/Subtype /Image /Width 2 /Height 3', data: new Uint8Array(6) }],
      ],
    });
    const reference = { kind: 'reference' as const, objectNumber: 4, generation: 0 };
    const xobjects = { kind: 'dictionary' as const, entries: new Map([['Im', reference]]) };
    const resources = {
      kind: 'dictionary' as const,
      entries: new Map([['XObject', xobjects]]),
    };
    let reads = 0;
    const source: DrawImage = {
      width: 2,
      get height() {
        reads += 1;
        return 3;
      },
      format: 'stencil',
      problem: undefined,
      rows: () => Array.from({ length: 3 }, () => new Uint8Array(2)).values(),
    };
    const spy = spyOn(imageXobject, 'createImageXObjectSource').mockReturnValue(source);

    const image = loadPageImage(document, resources, 'Im', createPageImageState());
    spy.mockRestore();
    const afterCopy = reads;
    const rows = image.rows();
    let count = 0;
    while (!rows.next().done) count += 1;

    expect(count).toBe(3);
    expect(reads).toBe(afterCopy);
  });
});
