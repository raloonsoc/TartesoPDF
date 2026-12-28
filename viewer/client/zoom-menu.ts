import type { FitMode } from './layout.ts';

type ZoomMenuElements = {
  readonly button: ViewerElement;
  readonly menu: ViewerElement;
};

type ZoomMenuActions = {
  currentFit(): FitMode;
  currentZoom(): number;
  fitWidth(): void;
  fitPage(): void;
  setZoom(zoom: number): void;
};

export function checkedZoomOption(fit: FitMode, zoom: number): string | undefined {
  if (fit !== 'none') return fit;
  const percent = zoom * 100;
  return Math.abs(percent - Math.round(percent)) < 0.01 && Math.round(percent) % 25 === 0
    ? String(Math.round(percent))
    : undefined;
}

export function bindZoomMenu(elements: ZoomMenuElements, actions: ZoomMenuActions): void {
  const { button, menu } = elements;
  const options: ViewerElement[] = [];
  menu.querySelectorAll('[data-zoom]').forEach((option) => {
    options.push(option);
  });

  function close(returnsFocus: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnsFocus) button.focus();
  }

  function open(): void {
    const checked = checkedZoomOption(actions.currentFit(), actions.currentZoom());
    for (const option of options) {
      option.setAttribute('aria-checked', String(option.dataset.zoom === checked));
    }
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const selected = options.find((option) => option.dataset.zoom === checked);
    (selected ?? options[0])?.focus();
  }

  function choose(value: string): void {
    if (value === 'width') actions.fitWidth();
    else if (value === 'page') actions.fitPage();
    else actions.setZoom(Number(value) / 100);
  }

  function moveFocus(delta: number): void {
    const focused = document.activeElement;
    const current = focused === null ? 0 : options.indexOf(focused);
    options[(current + delta + options.length) % options.length]?.focus();
  }

  button.addEventListener('click', () => {
    if (menu.hidden) open();
    else close(true);
  });
  for (const option of options) {
    option.addEventListener('click', () => {
      choose(option.dataset.zoom ?? '');
      close(true);
    });
  }
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close(true);
    if (event.key === 'Tab') close(false);
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    moveFocus(event.key === 'ArrowDown' ? 1 : -1);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target) && !button.contains(event.target)) close(false);
  });
}
