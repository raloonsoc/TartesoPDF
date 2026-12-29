const TOAST_DURATION_MS = 2800;

export function createToast(element: ViewerElement): (message: string) => void {
  let timer = 0;
  return (message) => {
    element.textContent = message;
    element.hidden = false;
    if (timer !== 0) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      element.hidden = true;
    }, TOAST_DURATION_MS);
  };
}
