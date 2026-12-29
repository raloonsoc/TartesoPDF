const PANEL_OVERLAY_WIDTH = 860;

export type SidePanel = {
  isOpen(): boolean;
  open(): void;
  close(): void;
  closeIfCovering(): void;
};

type SidePanelElements = {
  readonly reader: ViewerElement;
  readonly panel: ViewerElement;
  readonly toggle: ViewerElement;
  readonly close: ViewerElement;
};

export function panelCoversReading(windowWidth: number): boolean {
  return windowWidth <= PANEL_OVERLAY_WIDTH;
}

export function createSidePanel(elements: SidePanelElements, onChange: () => void): SidePanel {
  const { reader, panel, toggle, close } = elements;
  let visible = !panelCoversReading(window.innerWidth);

  function show(next: boolean): void {
    const returnsFocus = visible && !next && panel.contains(document.activeElement);
    visible = next;
    reader.classList.toggle('is-panel-closed', !visible);
    toggle.setAttribute('aria-expanded', String(visible));
    if (returnsFocus) toggle.focus();
    onChange();
  }

  function closeIfCovering(): void {
    if (visible && panelCoversReading(window.innerWidth)) show(false);
  }

  toggle.addEventListener('click', () => show(!visible));
  close.addEventListener('click', () => show(false));
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeIfCovering();
  });
  show(visible);

  return {
    isOpen: () => visible,
    open() {
      if (!visible) show(true);
    },
    close() {
      if (visible) show(false);
    },
    closeIfCovering,
  };
}
