import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { currentOutlineIndex, outlineMarks, readingLine } from '../viewer/client/outline-view.ts';
import { panelCoversReading } from '../viewer/client/side-panel.ts';
import { checkedZoomOption } from '../viewer/client/zoom-menu.ts';
import { createViewerServer } from '../viewer/server.ts';

const VIEWER = join(import.meta.dir, '..', 'viewer');
const FONT_FILES = [
  'alegreya-sans-400-latin.woff2',
  'alegreya-sans-400-latin-ext.woff2',
  'alegreya-sans-500-latin.woff2',
  'alegreya-sans-500-latin-ext.woff2',
  'grenze-600-latin.woff2',
];

function clientSources(): readonly string[] {
  const directory = join(VIEWER, 'client');
  return readdirSync(directory).map((name) => readFileSync(join(directory, name), 'utf8'));
}

function styleSheets(): readonly string[] {
  const directory = join(VIEWER, 'public', 'styles');
  const sheets = readdirSync(directory).map((name) => readFileSync(join(directory, name), 'utf8'));
  return [readFileSync(join(VIEWER, 'public', 'style.css'), 'utf8'), ...sheets];
}

describe('recursos de la interfaz del visor', () => {
  test('sirve las fuentes de la marca y ningún otro fichero de su carpeta', async () => {
    const server = await createViewerServer({ token: 'token-de-prueba' });
    try {
      for (const name of FONT_FILES) {
        const response = await fetch(`${server.origin}/fonts/${name}`);
        expect(response.status).toBe(200);
        expect(response.headers.get('content-type')).toBe('font/woff2');
        const signature = new Uint8Array(await response.arrayBuffer()).subarray(0, 4);
        expect(new TextDecoder().decode(signature)).toBe('wOF2');
      }
      for (const path of [
        '/fonts/grenze-OFL.txt',
        '/fonts/no-existe.woff2',
        '/fonts/..%2fstyle.css',
      ]) {
        expect((await fetch(`${server.origin}${path}`)).status).toBe(404);
      }
    } finally {
      server.stop();
    }
  });

  test('las hojas de estilo piden solo fuentes que el visor sirve', () => {
    const requested = styleSheets().flatMap((sheet) =>
      [...sheet.matchAll(/url\(['"]?([^'")]+)/g)].map((match) => match[1]),
    );
    expect(requested.toSorted()).toEqual(FONT_FILES.map((name) => `/fonts/${name}`).toSorted());
  });

  test('la página contiene cada elemento que busca el cliente', () => {
    const html = readFileSync(join(VIEWER, 'public', 'index.html'), 'utf8');
    const needed = clientSources().flatMap((source) =>
      [...source.matchAll(/needElement\('([^']+)'\)/g)].map((match) => match[1]),
    );
    expect(needed.length).toBeGreaterThan(10);
    for (const id of needed) expect(html).toContain(`id="${id}"`);
  });

  test('cada icono usado está dibujado en la propia página', () => {
    const html = readFileSync(join(VIEWER, 'public', 'index.html'), 'utf8');
    const used = [...html.matchAll(/href="#(icon-[a-z-]+)"/g)].map((match) => match[1]);
    expect(used.length).toBeGreaterThan(5);
    for (const id of used) expect(html).toContain(`<symbol id="${id}"`);
  });

  test('el modo oscuro no depende de un atributo que nadie pone', () => {
    for (const sheet of styleSheets()) expect(sheet).not.toContain('data-theme');
  });
});

describe('contraste de la interfaz del visor', () => {
  test('el número que se ve mientras carga una página se lee sobre el papel', () => {
    const sheet = readFileSync(join(VIEWER, 'public', 'styles', 'pages.css'), 'utf8');
    const color = /\.page-state \{[^}]*?color: #([0-9a-f]{6})/.exec(sheet)?.[1];
    if (color === undefined) throw new Error('Falta el color del número de página');
    const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((start) => {
      const channel = Number.parseInt(color.slice(start, start + 2), 16) / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    expect(1.05 / (luminance + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('navegación de la interfaz del visor', () => {
  test('marca el último apartado que ya ha empezado', () => {
    const offsets = [0, 900, 1300, 2000];
    expect(currentOutlineIndex(outlineMarks(offsets), 0)).toBe(0);
    expect(currentOutlineIndex(outlineMarks(offsets), 899)).toBe(0);
    expect(currentOutlineIndex(outlineMarks(offsets), 1300)).toBe(2);
    expect(currentOutlineIndex(outlineMarks(offsets), 99_999)).toBe(3);
  });

  test('no marca nada antes del primer apartado ni sin índice', () => {
    expect(currentOutlineIndex(outlineMarks([]), 500)).toBeUndefined();
    expect(currentOutlineIndex(outlineMarks([400]), 100)).toBeUndefined();
  });

  test('un índice desordenado o sin destino marca el apartado más cercano por encima', () => {
    expect(currentOutlineIndex(outlineMarks([undefined, 2000, 100, 900]), 1000)).toBe(3);
    expect(currentOutlineIndex(outlineMarks([undefined, undefined]), 1000)).toBeUndefined();
  });

  test('al llegar arriba de una página marca el título que se ve, no la sección anterior', () => {
    expect(currentOutlineIndex(outlineMarks([0, 7100]), readingLine(undefined, 7000, 740))).toBe(1);
  });

  test('al saltar a un apartado marca ese aunque el siguiente quede muy cerca', () => {
    const arrival = { position: 7016, scrollTop: 7000 };
    expect(
      currentOutlineIndex(outlineMarks([0, 7016, 7100]), readingLine(arrival, 7000, 740)),
    ).toBe(1);
  });

  test('al avanzar despacio nunca vuelve a una sección anterior', () => {
    let previous = 0;
    for (let scrollTop = 0; scrollTop <= 300; scrollTop += 1) {
      const current = currentOutlineIndex(
        outlineMarks([0, 100, 200]),
        readingLine(undefined, scrollTop, 800),
      );
      expect(current).toBeGreaterThanOrEqual(previous);
      previous = current ?? 0;
    }
  });

  test('entre un capítulo y su primer apartado en el mismo punto marca el capítulo', () => {
    expect(currentOutlineIndex(outlineMarks([0, 900, 900]), 950)).toBe(1);
  });

  test('el panel solo se superpone a la lectura en ventanas estrechas', () => {
    expect(panelCoversReading(1280)).toBe(false);
    expect(panelCoversReading(861)).toBe(false);
    expect(panelCoversReading(860)).toBe(true);
    expect(panelCoversReading(390)).toBe(true);
  });

  test('el menú de zoom marca el ajuste activo antes que el porcentaje', () => {
    expect(checkedZoomOption('width', 1)).toBe('width');
    expect(checkedZoomOption('page', 0.5)).toBe('page');
    expect(checkedZoomOption('none', 1)).toBe('100');
    expect(checkedZoomOption('none', 1.2)).toBeUndefined();
  });
});
