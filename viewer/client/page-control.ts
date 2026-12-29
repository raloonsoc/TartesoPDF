const PAGE_NUMBER = /^\d{1,3}(?:\.\d{3})+$|^\d+$/;

export type PageControl = {
  show(page: number, pageCount: number): void;
};

export function parsePageNumber(text: string, pageCount: number): number | undefined {
  const trimmed = text.trim();
  if (!PAGE_NUMBER.test(trimmed)) return undefined;
  const number = Number(trimmed.replaceAll('.', ''));
  return number >= 1 && number <= pageCount ? number - 1 : undefined;
}

export function createPageControl(
  elements: {
    readonly input: ViewerElement;
    readonly total: ViewerElement;
    readonly previous: ViewerElement;
    readonly next: ViewerElement;
    readonly stage: ViewerElement;
  },
  goToPage: (page: number) => void,
): PageControl {
  const { input, total, previous, next, stage } = elements;
  let currentPage = 0;
  let pageCount = 0;
  let isEdited = false;

  function restore(): void {
    isEdited = false;
    input.value = String(currentPage + 1);
  }

  function submit(): void {
    if (!isEdited) return;
    const page = parsePageNumber(input.value, pageCount);
    restore();
    if (page !== undefined && page !== currentPage) goToPage(page);
  }

  previous.addEventListener('click', () => goToPage(currentPage - 1));
  next.addEventListener('click', () => goToPage(currentPage + 1));
  input.addEventListener('focus', () => input.select());
  input.addEventListener('input', () => {
    isEdited = true;
  });
  input.addEventListener('blur', submit);
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') restore();
    if (event.key === 'Enter' || event.key === 'Escape') stage.focus();
  });

  return {
    show(page, count) {
      currentPage = page;
      pageCount = count;
      if (!isEdited) restore();
      total.textContent = `de ${count.toLocaleString('es-ES')}`;
      previous.disabled = page <= 0;
      next.disabled = page >= count - 1;
    },
  };
}
