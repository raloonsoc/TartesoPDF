import type { FitMode } from './layout.ts';
import { bindOptionMenu } from './option-menu.ts';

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

export function bindZoomMenu(
  elements: { readonly button: ViewerElement; readonly menu: ViewerElement },
  actions: ZoomMenuActions,
): void {
  bindOptionMenu(elements, {
    checked: () => checkedZoomOption(actions.currentFit(), actions.currentZoom()),
    choose(value) {
      if (value === 'width') actions.fitWidth();
      else if (value === 'page') actions.fitPage();
      else actions.setZoom(Number(value) / 100);
    },
  });
}
