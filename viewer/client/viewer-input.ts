export type ViewerInputElements = {
  readonly fileInput: ViewerElement;
  readonly dropzone: ViewerElement;
  readonly stage: ViewerElement;
  readonly prevPage: ViewerElement;
  readonly nextPage: ViewerElement;
  readonly zoomOut: ViewerElement;
  readonly zoomIn: ViewerElement;
  readonly zoomValue: ViewerElement;
  readonly zoomFit: ViewerElement;
};

export type ViewerInputActions = {
  openFile(file: ViewerFile): void;
  zoomBy(factor: number, anchor?: { readonly clientX: number; readonly clientY: number }): void;
  resetZoom(): void;
  changePage(delta: number): void;
  fitWidth(): void;
  scroll(): void;
  resize(): void;
};

const RESIZE_DELAY_MS = 120;
const ZOOM_STEP = 1.2;
const WHEEL_ZOOM_FACTOR = 0.002;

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
  elements.zoomValue.addEventListener('click', () => actions.resetZoom());
  elements.zoomFit.addEventListener('click', () => actions.fitWidth());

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

  elements.stage.addEventListener('dragover', (event) => {
    event.preventDefault();
    elements.dropzone.classList.add('is-dragging');
  });
  elements.stage.addEventListener('dragleave', (event) => {
    event.preventDefault();
    elements.dropzone.classList.remove('is-dragging');
  });
  elements.stage.addEventListener('drop', (event) => {
    event.preventDefault();
    elements.dropzone.classList.remove('is-dragging');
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
