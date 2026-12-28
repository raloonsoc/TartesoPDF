export type ViewerInputElements = {
  readonly fileInput: ViewerElement;
  readonly app: ViewerElement;
  readonly stage: ViewerElement;
  readonly prevPage: ViewerElement;
  readonly nextPage: ViewerElement;
  readonly zoomOut: ViewerElement;
  readonly zoomIn: ViewerElement;
};

export type ViewerInputActions = {
  openFile(file: ViewerFile): void;
  zoomBy(factor: number, anchor?: { readonly clientX: number; readonly clientY: number }): void;
  resetZoom(): void;
  changePage(delta: number): void;
  scroll(): void;
  resize(): void;
};

const RESIZE_DELAY_MS = 120;
const ZOOM_STEP = 1.2;
const WHEEL_ZOOM_FACTOR = 0.002;

function carriesFiles(event: ViewerEvent): boolean {
  return event.dataTransfer?.types.includes('Files') === true;
}

export function bindViewerInput(elements: ViewerInputElements, actions: ViewerInputActions): void {
  let scrollFrame = 0;
  let resizeTimer = 0;

  elements.fileInput.addEventListener('change', () => {
    const file = elements.fileInput.files?.item(0) ?? null;
    elements.fileInput.value = '';
    if (file !== null) actions.openFile(file);
  });
  elements.prevPage.addEventListener('click', () => actions.changePage(-1));
  elements.nextPage.addEventListener('click', () => actions.changePage(1));
  elements.zoomOut.addEventListener('click', () => actions.zoomBy(1 / ZOOM_STEP));
  elements.zoomIn.addEventListener('click', () => actions.zoomBy(ZOOM_STEP));

  elements.stage.addEventListener(
    'scroll',
    () => {
      if (scrollFrame !== 0) return;
      scrollFrame = window.requestAnimationFrame(() => {
        scrollFrame = 0;
        actions.scroll();
      });
    },
    { passive: true },
  );

  elements.stage.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_FACTOR);
      actions.zoomBy(factor, { clientX: event.clientX, clientY: event.clientY });
    },
    { passive: false },
  );

  elements.app.addEventListener('dragover', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    elements.app.classList.add('is-dragging');
  });
  elements.app.addEventListener('dragleave', (event) => {
    if (!elements.app.contains(event.relatedTarget)) elements.app.classList.remove('is-dragging');
  });
  elements.app.addEventListener('drop', (event) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    elements.app.classList.remove('is-dragging');
    const file = event.dataTransfer?.files.item(0) ?? null;
    if (file !== null) actions.openFile(file);
  });

  document.addEventListener('keydown', (event) => {
    const target = event.target;
    if (target?.closest('input, textarea, select') !== null) return;
    const command = event.ctrlKey || event.metaKey;
    if (command && (event.key === '+' || event.key === '=')) {
      event.preventDefault();
      actions.zoomBy(ZOOM_STEP);
      return;
    }
    if (command && event.key === '-') {
      event.preventDefault();
      actions.zoomBy(1 / ZOOM_STEP);
      return;
    }
    if (command && event.key === '0') {
      event.preventDefault();
      actions.resetZoom();
      return;
    }
    if (event.key === 'ArrowLeft') actions.changePage(-1);
    if (event.key === 'ArrowRight') actions.changePage(1);
  });

  window.addEventListener('resize', () => {
    if (resizeTimer !== 0) window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;
      actions.resize();
    }, RESIZE_DELAY_MS);
  });
}
