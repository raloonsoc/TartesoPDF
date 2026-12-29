import { bindOptionMenu } from './option-menu.ts';

const DEFAULT_TONE = 'white';

export function bindPaperTone(elements: {
  readonly button: ViewerElement;
  readonly menu: ViewerElement;
  readonly strip: ViewerElement;
}): void {
  const { button, menu, strip } = elements;
  bindOptionMenu(
    { button, menu },
    {
      checked: () => strip.dataset.tone ?? DEFAULT_TONE,
      choose(value) {
        strip.dataset.tone = value;
      },
    },
  );
}
