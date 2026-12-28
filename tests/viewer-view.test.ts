import { describe, expect, test } from 'bun:test';
import { DocumentSession } from '../viewer/client/document-session.ts';
import { DocumentView } from '../viewer/client/document-view.ts';
import { bindViewerInput } from '../viewer/client/viewer-input.ts';
import { FakeElement, withFakePage } from './viewer-fake-dom.ts';

const PAGE_COUNT = 8;
const FULL_WIDTH_ZOOM_AT_ONE = 595 * (96 / 72) + 48;

function openedView(width: number, height: number): { view: DocumentView; stage: FakeElement } {
  const pending = () => new Promise<never>(() => {});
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
  const view = new DocumentView({
    session: new DocumentSession({
      request: pending,
      renderPage: pending,
      readDocument: pending,
      recoverDocument: pending,
      deleteDocument: pending,
    }),
    stage,
    strip: new FakeElement(),
    reader: new FakeElement(),
    welcome: new FakeElement(),
    welcomeStatus: new FakeElement(),
    documentName: new FakeElement(),
    pageInfo: new FakeElement(),
    prevPage: new FakeElement(),
    nextPage: new FakeElement(),
    zoomValue: new FakeElement(),
    status: new FakeElement(),
    alert: new FakeElement(),
    alertText: new FakeElement(),
  });
  view.openDocumentSummary({ id: 'doc', name: 'prueba.pdf', pageCount: PAGE_COUNT, size: 4 });
  return { view, stage };
}

function expectWholePage(view: DocumentView, stage: FakeElement, page: number): void {
  const metrics = view.getPageMetrics(page);
  if (metrics === undefined) throw new Error('Falta la página');
  expect(metrics.top).toBeGreaterThanOrEqual(stage.scrollTop);
  expect(metrics.top + metrics.height).toBeLessThanOrEqual(stage.scrollTop + stage.clientHeight);
  expect(view.getCurrentPage()).toBe(page);
}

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
          prevPage: new FakeElement(),
          nextPage: new FakeElement(),
          zoomOut: new FakeElement(),
          zoomIn: new FakeElement(),
        },
        {
          openFile: (file) => opened.push(file.name),
          zoomBy: ignore,
          resetZoom: ignore,
          changePage: ignore,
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
