import { expect, test } from 'bun:test';
import { PageTextStore } from '../viewer/client/page-text-source.ts';
import { buildPageLayout, searchPage } from '../viewer/client/text-layout.ts';

function layoutOf(value: string, maxSearchChars: number) {
  const glyphs = Array.from(value, (text, index) => ({
    text,
    x: index * 5,
    y: 50,
    width: 5,
    height: 10,
  }));
  return buildPageLayout(glyphs, { maxSearchChars });
}

test('el final del índice no separa las dos unidades de un emoji', () => {
  const short = layoutOf('A😀B', 2);
  expect(short.searchText).toBe('a');
  expect(short.truncated).toBe(true);
  expect(short.searchMap.length).toBe(short.searchText.length);
  const exact = layoutOf('A😀B', 3);
  expect(exact.searchText).toBe('a😀');
  expect(exact.searchMap.length).toBe(exact.searchText.length);
});

test('la búsqueda compone jamo de compatibilidad sin perder sus dos glifos', () => {
  const layout = layoutOf('ㄱㅏ', 1);
  expect(layout.searchText).toBe('가');
  expect(layout.searchMap[0]?.map((ref) => ref.glyphIndex)).toEqual([0, 1]);
  expect(searchPage(layout, '가', 0)).toHaveLength(1);
});

test('dos respuestas simultáneas conservan sus propios caracteres UTF-8 partidos', async () => {
  const letters = ['á', 'ñ'];
  const encoder = new TextEncoder();
  const streams = letters.map(() => new TransformStream<Uint8Array, Uint8Array>());
  const store = new PageTextStore(async (path) => {
    const stream = streams[Number(path.split('/').at(-1))];
    if (!stream) throw new Error('Página inesperada');
    return new Response(stream.readable);
  }, 'documento');
  const pages = Promise.all(letters.map((_, page) => store.getPage(page)));
  const parts = streams.map((stream, page) => {
    const glyphs = [{ text: letters[page], x: 1, y: 2, width: 3, height: 10, angle: 0 }];
    const data = encoder.encode(
      JSON.stringify({ page, glyphs, completion: 'complete', truncated: false }),
    );
    const cut = data.indexOf(0xc3) + 1;
    return {
      writer: stream.writable.getWriter(),
      first: data.slice(0, cut),
      last: data.slice(cut),
    };
  });
  for (const part of parts) await part.writer.write(part.first);
  for (const part of parts) {
    await part.writer.write(part.last);
    await part.writer.close();
  }
  expect((await pages).map((page) => page.glyphs[0]?.text)).toEqual(letters);
});
