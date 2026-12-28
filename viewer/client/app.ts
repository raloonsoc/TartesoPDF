/// <reference path="./dom.d.ts" />
import { type DocumentSummary, type RenderedPage, type ViewerApi, ViewerApiError } from './api.ts';

const MAX_CANVAS_SIDE = 2200;
const MIN_CANVAS_SIDE = 640;
const MAX_DEVICE_PIXEL_RATIO = 2;

function needElement(id: string): ViewerElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`Falta el elemento ${id} en la interfaz`);
  return element;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function messageOf(error: unknown): string {
  if (error instanceof ViewerApiError) return error.message;
  if (error instanceof Error && error.message.length > 0) return error.message;
  return 'No se pudo completar la operación';
}

function formatMilliseconds(value: number): string {
  return `${value.toFixed(2).replace('.', ',')} ms`;
}

export function startApp(api: ViewerApi): void {
  const fileInput = needElement('file-input');
  const dropzone = needElement('dropzone');
  const stage = needElement('stage');
  const welcome = needElement('welcome');
  const pageArea = needElement('page-area');
  const canvas = needElement('page-canvas');
  const pageControls = needElement('page-controls');
  const prevPage = needElement('prev-page');
  const nextPage = needElement('next-page');
  const pageInfo = needElement('page-info');
  const documentName = needElement('document-name');
  const status = needElement('status');
  const alert = needElement('alert');

  let documentInfo: DocumentSummary | undefined;
  let pageIndex = 0;
  let generation = 0;
  let pageController: AbortController | undefined;

  function setStatus(message: string): void {
    status.textContent = message;
  }

  function showAlert(message: string | undefined): void {
    if (message === undefined) {
      alert.hidden = true;
      alert.textContent = '';
      return;
    }
    alert.textContent = message;
    alert.hidden = false;
  }

  function updatePageControls(): void {
    if (documentInfo === undefined) {
      pageControls.hidden = true;
      return;
    }
    pageControls.hidden = false;
    pageInfo.textContent = `${pageIndex + 1} / ${documentInfo.pageCount}`;
    prevPage.disabled = pageIndex <= 0;
    nextPage.disabled = pageIndex >= documentInfo.pageCount - 1;
  }

  function desiredSide(): number {
    const ratio = Math.min(window.devicePixelRatio || 1, MAX_DEVICE_PIXEL_RATIO);
    const width = Math.max(stage.clientWidth, 720);
    const side = Math.round(width * ratio);
    return Math.min(MAX_CANVAS_SIDE, Math.max(MIN_CANVAS_SIDE, side));
  }

  function drawPage(rendered: RenderedPage): void {
    const context = canvas.getContext('2d');
    if (context === null) throw new Error('El navegador no permite dibujar en Canvas');
    const image = new ImageData(rendered.pixels, rendered.width, rendered.height);
    canvas.width = rendered.width;
    canvas.height = rendered.height;
    context.putImageData(image, 0, 0);
    welcome.hidden = true;
    pageArea.hidden = false;
  }

  async function showPage(targetIndex: number): Promise<void> {
    if (documentInfo === undefined) return;
    const current = ++generation;
    pageController?.abort();
    const controller = new AbortController();
    pageController = controller;
    pageIndex = targetIndex;
    updatePageControls();
    setStatus(`Dibujando la página ${pageIndex + 1} de ${documentInfo.pageCount}…`);
    showAlert(undefined);
    try {
      const rendered = await api.renderPage(
        documentInfo.id,
        pageIndex,
        desiredSide(),
        controller.signal,
      );
      if (current !== generation) return;
      drawPage(rendered);
      updatePageControls();
      const notes: string[] = [];
      if (rendered.partial) notes.push('dibujada en parte');
      if (rendered.problemCount > 0) notes.push(`${rendered.problemCount} avisos`);
      const suffix = notes.length > 0 ? ` · ${notes.join(' · ')}` : '';
      setStatus(
        `Página ${pageIndex + 1} de ${documentInfo.pageCount} · ${formatMilliseconds(rendered.renderMs)}${suffix}`,
      );
    } catch (error) {
      if (current !== generation || isAbortError(error)) return;
      const message = messageOf(error);
      showAlert(message);
      setStatus('No se pudo dibujar la página');
    }
  }

  async function openFile(file: ViewerFile): Promise<void> {
    if (file.size === 0) {
      showAlert('El fichero está vacío');
      return;
    }
    const previousId = documentInfo?.id;
    const current = ++generation;
    pageController?.abort();
    const controller = new AbortController();
    pageController = controller;
    documentInfo = undefined;
    updatePageControls();
    showAlert(undefined);
    setStatus(`Abriendo ${file.name}…`);
    documentName.textContent = file.name;
    try {
      if (previousId !== undefined) await api.deleteDocument(previousId, controller.signal);
      const bytes = await file.arrayBuffer();
      if (current !== generation) return;
      const summary = await api.uploadDocument(bytes, file.name, controller.signal);
      if (current !== generation) return;
      documentInfo = summary;
      documentName.textContent = `${summary.name} · ${summary.pageCount} ${
        summary.pageCount === 1 ? 'página' : 'páginas'
      }`;
      await showPage(0);
    } catch (error) {
      if (current !== generation || isAbortError(error)) return;
      const message = messageOf(error);
      showAlert(message);
      setStatus('No se pudo abrir el documento');
      pageControls.hidden = true;
    }
  }

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.item(0) ?? null;
    fileInput.value = '';
    if (file === null) return;
    void openFile(file);
  });

  prevPage.addEventListener('click', () => {
    if (documentInfo === undefined || pageIndex <= 0) return;
    void showPage(pageIndex - 1);
  });

  nextPage.addEventListener('click', () => {
    if (documentInfo === undefined || pageIndex >= documentInfo.pageCount - 1) return;
    void showPage(pageIndex + 1);
  });

  stage.addEventListener('dragover', (event) => {
    event.preventDefault();
    dropzone.classList.add('is-dragging');
  });
  stage.addEventListener('dragleave', (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragging');
  });
  stage.addEventListener('drop', (event) => {
    event.preventDefault();
    dropzone.classList.remove('is-dragging');
    const file = event.dataTransfer?.files.item(0) ?? null;
    if (file !== null) void openFile(file);
  });

  document.addEventListener('keydown', (event) => {
    if (documentInfo === undefined) return;
    if (event.key === 'ArrowLeft' && pageIndex > 0) void showPage(pageIndex - 1);
    if (event.key === 'ArrowRight' && pageIndex < documentInfo.pageCount - 1) {
      void showPage(pageIndex + 1);
    }
  });

  setStatus('Elige un PDF para empezar');
}
