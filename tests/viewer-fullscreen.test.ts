import { describe, expect, test } from 'bun:test';
import { bindFullscreen } from '../viewer/client/fullscreen.ts';
import { bindViewerInput } from '../viewer/client/viewer-input.ts';
import { FakeElement, FakeListeners, withFakePage } from './viewer-fake-dom.ts';

function fakePanel(startsOpen: boolean) {
  let open = startsOpen;
  return {
    isOpen: () => open,
    open: () => {
      open = true;
    },
    close: () => {
      open = false;
    },
    closeIfCovering: () => {},
  };
}

type FullscreenScene = {
  readonly reader: FakeElement;
  readonly button: FakeElement;
  readonly panel: ReturnType<typeof fakePanel>;
  readonly notices: readonly string[];
  readonly resizes: () => number;
  readonly toggle: () => Promise<void>;
  readonly browserSets: (isFullscreen: boolean) => void;
};

function withFullscreen(
  { panelOpen = true, isEnabled = true, isDenied = false },
  run: (scene: FullscreenScene) => Promise<void> | void,
): Promise<void> | void {
  const previous: unknown = Reflect.get(globalThis, 'document');
  const page = Object.assign(new FakeListeners(), {
    fullscreenEnabled: isEnabled,
    fullscreenElement: null as FakeElement | null,
    documentElement: Object.assign(new FakeElement(), {
      requestFullscreen: async () => {
        if (isDenied) throw new TypeError('denegado');
        browserSets(true);
      },
    }),
    exitFullscreen: async () => browserSets(false),
  });
  function browserSets(isFullscreen: boolean): void {
    page.fullscreenElement = isFullscreen ? page.documentElement : null;
    page.emit('fullscreenchange', new Event('fullscreenchange') as unknown as ViewerEvent);
  }
  Reflect.set(globalThis, 'document', page);
  const reader = new FakeElement();
  const button = new FakeElement();
  const panel = fakePanel(panelOpen);
  const notices: string[] = [];
  let resizes = 0;
  const toggle = bindFullscreen({ button, reader, stage: new FakeElement() }, panel, {
    resize: () => {
      resizes += 1;
    },
    notify: (message) => notices.push(message),
  });
  const restore = () => Reflect.set(globalThis, 'document', previous);
  const scene = { reader, button, panel, notices, resizes: () => resizes, toggle, browserSets };
  return Promise.resolve(run(scene)).finally(restore);
}

describe('pantalla completa del visor', () => {
  test('al entrar oculta el panel y al salir lo devuelve', () =>
    withFullscreen({}, async ({ toggle, reader, panel, resizes }) => {
      await toggle();
      expect(reader.classList.contains('is-fullscreen')).toBe(true);
      expect(panel.isOpen()).toBe(false);
      await toggle();
      expect(reader.classList.contains('is-fullscreen')).toBe(false);
      expect(panel.isOpen()).toBe(true);
      expect(resizes()).toBe(2);
    }));

  test('recupera la interfaz cuando el navegador sale por su cuenta', () =>
    withFullscreen({}, async ({ toggle, browserSets, reader, panel }) => {
      await toggle();
      browserSets(false);
      expect(reader.classList.contains('is-fullscreen')).toBe(false);
      expect(panel.isOpen()).toBe(true);
    }));

  test('no abre al salir un panel que estaba cerrado', () =>
    withFullscreen({ panelOpen: false }, async ({ toggle, panel }) => {
      await toggle();
      await toggle();
      expect(panel.isOpen()).toBe(false);
    }));

  test('si el navegador se niega, avisa y deja la interfaz como estaba', () =>
    withFullscreen({ isDenied: true }, async ({ toggle, reader, panel, notices }) => {
      await toggle();
      expect(notices).toEqual(['El navegador no permite la pantalla completa']);
      expect(reader.classList.contains('is-fullscreen')).toBe(false);
      expect(panel.isOpen()).toBe(true);
    }));

  test('no enseña el botón si el navegador no admite el modo', () =>
    withFullscreen({ isEnabled: false }, ({ button }) => {
      expect(button.hidden).toBe(true);
    }));
});

function togglesAfterKey(event: Partial<ViewerEvent>, isWriting = false): number {
  let toggles = 0;
  withFakePage((page) => {
    const element = new FakeElement();
    bindViewerInput(
      { fileInput: element, app: element, stage: element, zoomOut: element, zoomIn: element },
      {
        openFile: () => {},
        zoomBy: () => {},
        resetZoom: () => {},
        changePage: () => {},
        toggleFullscreen: () => {
          toggles += 1;
        },
        scroll: () => {},
        resize: () => {},
      },
    );
    const field = new FakeElement();
    const target = Object.assign(new FakeElement(), { closest: () => (isWriting ? field : null) });
    page.emit('keydown', { target, ...event } as ViewerEvent);
  });
  return toggles;
}

describe('tecla de pantalla completa', () => {
  test('la F cambia de modo, también en mayúscula', () => {
    expect(togglesAfterKey({ key: 'f' })).toBe(1);
    expect(togglesAfterKey({ key: 'F', shiftKey: true })).toBe(1);
  });

  test('no actúa al escribir, con un atajo del navegador ni al mantenerla pulsada', () => {
    expect(togglesAfterKey({ key: 'f' }, true)).toBe(0);
    expect(togglesAfterKey({ key: 'f', ctrlKey: true })).toBe(0);
    expect(togglesAfterKey({ key: 'f', metaKey: true })).toBe(0);
    expect(togglesAfterKey({ key: 'f', altKey: true })).toBe(0);
    expect(togglesAfterKey({ key: 'f', repeat: true })).toBe(0);
  });
});
