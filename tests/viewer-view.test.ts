import { describe, expect, test } from 'bun:test';
import { DocumentSession } from '../viewer/client/document-session.ts';
import { DocumentView } from '../viewer/client/document-view.ts';
import { bindViewerInput } from '../viewer/client/viewer-input.ts';
import { FakeElement, withFakePage } from './viewer-fake-dom.ts';

const PAGE_COUNT = 8;
const FULL_WIDTH_ZOOM_AT_ONE = 595 * (96 / 72) + 48;

type RenderPage = ConstructorParameters<typeof DocumentSession>[0]['renderPage'];

const pending = () => new Promise<never>(() => {});

function openedView(
  width: number,
  height: number,
  renderPage: RenderPage = pending,
): { view: DocumentView; stage: FakeElement } {
  const stage = new FakeElement();
  stage.clientWidth = width;
  stage.clientHeight = height;
  stage.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: stage.clientWidth,
    bottom: stage.clientHeight,
    width: stage.clientWidth,
    height: stage.clientHeight,
    x: 0,
    y: 0,
  });
  const session = new DocumentSession({
    request: pending,
    renderPage,
    readDocument: pending,
    recoverDocument: pending,
    deleteDocument: pending,
  });
  const summary = { id: 'doc', name: 'prueba.pdf', pageCount: PAGE_COUNT, size: 4 };
  session.setDocument(summary, {
    name: summary.name,
    size: summary.size,
    arrayBuffer: pending,
  });
  const view = new DocumentView({
    session,
    stage,
    strip: new FakeElement(),
    reader: new FakeElement(),
    welcome: new FakeElement(),
    welcomeStatus: new FakeElement(),
    documentName: new FakeElement(),
    showCurrentPage: () => {},
    zoomValue: new FakeElement(),
    status: new FakeElement(),
    alert: new FakeElement(),
    alertText: new FakeElement(),
  });
  view.openDocumentSummary(summary);
  return { view, stage };
}

function expectWholePage(view: DocumentView, stage: FakeElement, page: number): void {
  const metrics = view.getPageMetrics(page);
  if (metrics === undefined) throw new Error('Falta la página');
  expect(metrics.top).toBeGreaterThanOrEqual(stage.scrollTop);
  expect(metrics.top + metrics.height).toBeLessThanOrEqual(stage.scrollTop + stage.clientHeight);
  expect(view.getCurrentPage()).toBe(page);
}

describe('prioridad de la lectura en el visor', () => {
  test('no está libre mientras el tamaño real de una página puede descubrir otra', async () => {
    const requested: number[] = [];
    let deliver = (): void => {};
    const box = { left: 0, bottom: 0, right: 600, top: 300 };
    await withFakePage(async () => {
      const { view } = openedView(1008, 250, (_id, page) => {
        requested.push(page);
        if (page !== 0) return pending();
        return new Promise((resolve) => {
          deliver = () =>
            resolve({
              page,
              side: 4096,
              width: 1,
              height: 1,
              widthPoints: 600,
              heightPoints: 300,
              geometry: { cropBox: box, rotation: 0, userUnit: 1 },
              pixels: new Uint8ClampedArray(4),
              renderMs: 1,
              partial: false,
              problemCount: 0,
            });
        });
      });
      view.setZoom(0.25);
      await Bun.sleep(1);
      expect(requested).not.toContain(1);
      deliver();
      for (let turn = 0; !requested.includes(1) && turn < 100; turn += 1) {
        expect(view.isReadingIdle()).toBe(false);
        await Promise.resolve();
      }
      expect(requested).toContain(1);
      expect(view.isReadingIdle()).toBe(false);
    });
  });
});

describe('ajuste de la página en el visor', () => {
  test('página completa deja entera en pantalla la página que se estaba leyendo', () => {
    withFakePage(() => {
      const { view, stage } = openedView(1008, 736);
      view.scrollToPage(3);
      view.fitPage();
      expectWholePage(view, stage, 3);
    });
  });

  test('la página completa sigue entera al cambiar el tamaño de la zona de lectura', () => {
    withFakePage(() => {
      const { view, stage } = openedView(1008, 736);
      view.scrollToPage(3);
      view.fitPage();
      stage.clientWidth = 1280;
      stage.clientHeight = 500;
      view.resize();
      expectWholePage(view, stage, 3);
    });
  });

  test('al cambiar el tamaño de la zona de lectura no se mueve el principio de la página', () => {
    withFakePage(() => {
      const { view, stage } = openedView(1008, 736);
      view.fitWidth();
      const distanceToPage = (page: number): number =>
        (view.getPageMetrics(page)?.top ?? Number.NaN) - stage.scrollTop;
      for (const page of [0, 3]) {
        view.scrollToPage(page);
        const before = distanceToPage(page);
        stage.clientWidth = 1304;
        stage.clientHeight = 800;
        view.resize();
        expect(distanceToPage(page)).toBeCloseTo(before);
        stage.clientWidth = 1008;
        stage.clientHeight = 736;
        view.resize();
        expect(distanceToPage(page)).toBeCloseTo(before);
      }
    });
  });

  test('al estrechar y ensanchar la lectura sigue indicando la página a la que se saltó', () => {
    withFakePage(() => {
      const { view, stage } = openedView(1304, 800);
      view.fitWidth();
      for (let page = 0; page < PAGE_COUNT - 1; page += 1) {
        view.scrollToPage(page);
        const before = (view.getPageMetrics(page)?.top ?? Number.NaN) - stage.scrollTop;
        for (const width of [1008, 390, 1304]) {
          stage.clientWidth = width;
          view.resize();
          expect(view.getCurrentPage()).toBe(page);
          const after = (view.getPageMetrics(page)?.top ?? Number.NaN) - stage.scrollTop;
          expect(after).toBeCloseTo(before);
        }
      }
    });
  });

  test('no salta de página si el cambio de tamaño llega con el hueco entre dos páginas arriba', () => {
    withFakePage(() => {
      const { view, stage } = openedView(1008, 736);
      view.fitWidth();
      stage.scrollTop = (view.getPageMetrics(4)?.top ?? Number.NaN) - 36;
      stage.clientWidth = 1304;
      view.resize();
      const distance = (view.getPageMetrics(4)?.top ?? Number.NaN) - stage.scrollTop;
      expect(distance).toBeCloseTo(36);
    });
  });

  test('elegir un tamaño fijo igual al actual desactiva el ajuste', () => {
    withFakePage(() => {
      const { view, stage } = openedView(FULL_WIDTH_ZOOM_AT_ONE, 736);
      view.fitWidth();
      const zoom = view.getZoom();
      view.setZoom(zoom);
      expect(view.getFitMode()).toBe('none');
      stage.clientWidth += 272;
      view.resize();
      expect(view.getZoom()).toBe(zoom);
    });
  });
});

describe('soltar un PDF en el visor', () => {
  test('lo abre aunque caiga fuera de la aplicación, como en un diálogo', () => {
    withFakePage((page) => {
      const app = new FakeElement();
      const opened: string[] = [];
      const ignore = (): void => {};
      bindViewerInput(
        {
          app,
          fileInput: new FakeElement(),
          stage: new FakeElement(),
          zoomOut: new FakeElement(),
          zoomIn: new FakeElement(),
        },
        {
          openFile: (file) => opened.push(file.name),
          zoomBy: ignore,
          resetZoom: ignore,
          changePage: ignore,
          toggleFullscreen: ignore,
          scroll: ignore,
          resize: ignore,
        },
      );
      const file: ViewerFile = {
        name: 'soltado.pdf',
        size: 1,
        type: 'application/pdf',
        arrayBuffer: () => Promise.resolve(new ArrayBuffer(1)),
      };
      const files: ViewerFileList = { length: 1, item: () => file };
      let prevented = 0;
      const event: ViewerEvent = {
        preventDefault: () => {
          prevented += 1;
        },
        stopPropagation: ignore,
        target: null,
        currentTarget: null,
        relatedTarget: null,
        clientX: 0,
        clientY: 0,
        button: 0,
        buttons: 0,
        pointerId: 0,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        altKey: false,
        repeat: false,
        key: '',
        deltaY: 0,
        deltaMode: 0,
        dataTransfer: { types: ['Files'], files, dropEffect: 'none' },
        files: null,
      };
      page.emit('dragover', event);
      expect(app.classList.contains('is-dragging')).toBe(true);
      page.emit('dragleave', event);
      expect(app.classList.contains('is-dragging')).toBe(false);
      page.emit('dragover', event);
      page.emit('drop', event);
      expect(app.classList.contains('is-dragging')).toBe(false);
      expect(opened).toEqual(['soltado.pdf']);
      expect(prevented).toBe(3);
    });
  });
});
