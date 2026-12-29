type OptionMenuElements = {
  readonly button: ViewerElement;
  readonly menu: ViewerElement;
};

type OptionMenuActions = {
  checked(): string | undefined;
  choose(value: string): void;
};

export function bindOptionMenu(elements: OptionMenuElements, actions: OptionMenuActions): void {
  const { button, menu } = elements;
  const options: ViewerElement[] = [];
  menu.querySelectorAll('[data-value]').forEach((option) => {
    options.push(option);
  });

  function close(returnsFocus: boolean): void {
    if (menu.hidden) return;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (returnsFocus) button.focus();
  }

  function open(): void {
    const checked = actions.checked();
    for (const option of options) {
      option.setAttribute('aria-checked', String(option.dataset.value === checked));
    }
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const selected = options.find((option) => option.dataset.value === checked);
    (selected ?? options[0])?.focus();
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
      actions.choose(option.dataset.value ?? '');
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
  menu.addEventListener('focusout', ({ relatedTarget }) => {
    if (relatedTarget === null) return;
    if (!menu.contains(relatedTarget) && !button.contains(relatedTarget)) close(false);
  });
  document.addEventListener('pointerdown', (event) => {
    if (!menu.contains(event.target) && !button.contains(event.target)) close(false);
  });
}
