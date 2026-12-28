import type { SidePanel } from './side-panel.ts';

type FullscreenElements = {
  readonly button: ViewerElement;
  readonly reader: ViewerElement;
  readonly stage: ViewerElement;
};

type FullscreenActions = {
  resize(): void;
  notify(message: string): void;
};

export function bindFullscreen(
  { button, reader, stage }: FullscreenElements,
  panel: SidePanel,
  actions: FullscreenActions,
): () => Promise<void> {
  let isActive = false;
  let reopensPanel = false;

  function follow(): void {
    const next = document.fullscreenElement !== null;
    if (next === isActive) return;
    isActive = next;
    reader.classList.toggle('is-fullscreen', isActive);
    button.setAttribute('aria-pressed', String(isActive));
    if (isActive) {
      reopensPanel = panel.isOpen();
      panel.close();
      stage.focus();
    } else if (reopensPanel) {
      panel.open();
    }
    actions.resize();
  }

  async function toggle(): Promise<void> {
    try {
      if (document.fullscreenElement !== null) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      actions.notify('El navegador no permite la pantalla completa');
    }
  }

  button.hidden = !document.fullscreenEnabled;
  button.addEventListener('click', () => void toggle());
  document.addEventListener('fullscreenchange', follow);
  return toggle;
}
