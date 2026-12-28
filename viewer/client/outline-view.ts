import type { LinkDestination, OutlineEntryData } from './links-model.ts';

const MAX_RENDERED_OUTLINE = 2000;
const MAX_OUTLINE_TITLE = 1024;
const ARRIVAL_MARGIN = 24;
const READING_LINE = 0.25;

type OutlineState =
  | { readonly kind: 'empty' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed' }
  | {
      readonly kind: 'ready';
      readonly entries: readonly OutlineEntryData[];
      readonly truncated: boolean;
    };

type OutlineView = {
  render(state: OutlineState): void;
  measure(offsetOf: (destination: LinkDestination) => number | undefined): void;
  follow(scrollTop: number): void;
  reveal(): void;
};

type OutlineRow = {
  readonly button: ViewerElement;
  readonly destination: LinkDestination;
};

export function readingLine(
  offsets: readonly (number | undefined)[],
  scrollTop: number,
  viewportHeight: number,
): number {
  const arrival = scrollTop + ARRIVAL_MARGIN;
  const hasArrived = offsets.some(
    (offset) => offset !== undefined && offset >= scrollTop && offset <= arrival,
  );
  return hasArrived ? arrival : scrollTop + viewportHeight * READING_LINE;
}

export function currentOutlineIndex(
  offsets: readonly (number | undefined)[],
  scrollTop: number,
): number | undefined {
  let current: number | undefined;
  let nearest = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < offsets.length; index += 1) {
    const offset = offsets[index];
    if (offset === undefined || offset > scrollTop || offset <= nearest) continue;
    nearest = offset;
    current = index;
  }
  return current;
}

export function createOutlineView(
  elements: { readonly nav: ViewerElement; readonly status: ViewerElement },
  onNavigate: (destination: LinkDestination) => void,
): OutlineView {
  const { nav, status } = elements;
  let rows: OutlineRow[] = [];
  let offsets: (number | undefined)[] = [];
  let currentRow: OutlineRow | undefined;

  function showStatus(message: string): void {
    status.textContent = message;
    status.hidden = message.length === 0;
  }

  function buildEntry(entry: OutlineEntryData, depth: number): ViewerElement {
    const title = entry.title.slice(0, MAX_OUTLINE_TITLE).trim() || '(Sin título)';
    const destination = entry.destination;
    const element = document.createElement(destination === undefined ? 'span' : 'button');
    element.className = destination === undefined ? 'outline-label' : 'outline-link';
    element.style.setProperty('--outline-depth', String(depth));
    element.title = title;
    const label = document.createElement('span');
    label.className = 'outline-title';
    label.textContent = title;
    element.append(label);
    if (destination === undefined) return element;
    const page = document.createElement('span');
    page.className = 'outline-page';
    page.textContent = String(destination.pageIndex + 1);
    element.append(page);
    element.setAttribute('type', 'button');
    element.addEventListener('click', () => onNavigate(destination));
    rows.push({ button: element, destination });
    return element;
  }

  function buildEntries(entries: readonly OutlineEntryData[], alreadyTruncated: boolean): void {
    let rendered = 0;
    let truncated = alreadyTruncated;
    const buildList = (level: readonly OutlineEntryData[], depth: number): ViewerElement => {
      const list = document.createElement('ul');
      list.className = 'outline-list';
      for (const entry of level) {
        if (rendered >= MAX_RENDERED_OUTLINE) {
          truncated = true;
          break;
        }
        rendered += 1;
        const item = document.createElement('li');
        item.append(buildEntry(entry, depth));
        if (entry.children.length > 0) item.append(buildList(entry.children, depth + 1));
        list.append(item);
      }
      return list;
    };
    nav.append(buildList(entries, 0));
    if (truncated) showStatus('Se muestra solo una parte del índice.');
  }

  function reveal(): void {
    currentRow?.button.scrollIntoView({ block: 'nearest' });
  }

  return {
    reveal,
    render(state) {
      nav.textContent = '';
      rows = [];
      offsets = [];
      currentRow = undefined;
      showStatus('');
      if (state.kind === 'empty') return;
      if (state.kind === 'loading') {
        showStatus('Cargando índice…');
        return;
      }
      if (state.kind === 'failed') {
        showStatus('No se pudo leer el índice del documento.');
        return;
      }
      if (state.entries.length > 0) {
        buildEntries(state.entries, state.truncated);
        return;
      }
      showStatus(
        state.truncated
          ? 'El índice es demasiado grande para mostrarlo.'
          : 'Este documento no tiene índice.',
      );
    },
    measure(offsetOf) {
      offsets = rows.map((row) => offsetOf(row.destination));
    },
    follow(scrollTop) {
      const index = currentOutlineIndex(offsets, scrollTop);
      const next = index === undefined ? undefined : rows[index];
      if (next === currentRow) return;
      currentRow?.button.removeAttribute('aria-current');
      next?.button.setAttribute('aria-current', 'location');
      currentRow = next;
      reveal();
    },
  };
}
