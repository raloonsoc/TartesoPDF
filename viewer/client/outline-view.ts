import type { LinkDestination, OutlineEntryData } from './links-model.ts';

const MAX_RENDERED_OUTLINE = 2000;
const MAX_OUTLINE_TITLE = 1024;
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
  follow(position: number): void;
  reveal(): void;
};

type OutlineRow = {
  readonly button: ViewerElement;
  readonly destination: LinkDestination;
};

export type Arrival = {
  readonly position: number;
  readonly scrollTop: number;
};

export function readingLine(
  arrival: Arrival | undefined,
  scrollTop: number,
  viewportHeight: number,
): number {
  return arrival?.position ?? scrollTop + viewportHeight * READING_LINE;
}

type OutlineMark = {
  readonly offset: number;
  readonly index: number;
};

export function outlineMarks(offsets: readonly (number | undefined)[]): readonly OutlineMark[] {
  const firstIndex = new Map<number, number>();
  for (const [index, offset] of offsets.entries()) {
    if (offset !== undefined && !firstIndex.has(offset)) firstIndex.set(offset, index);
  }
  return [...firstIndex]
    .map(([offset, index]) => ({ offset, index }))
    .sort((left, right) => left.offset - right.offset);
}

export function currentOutlineIndex(
  marks: readonly OutlineMark[],
  position: number,
): number | undefined {
  let low = 0;
  let high = marks.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((marks[middle]?.offset ?? Number.POSITIVE_INFINITY) <= position) low = middle + 1;
    else high = middle;
  }
  return marks[low - 1]?.index;
}

export function createOutlineView(
  elements: { readonly nav: ViewerElement; readonly status: ViewerElement },
  onNavigate: (destination: LinkDestination) => void,
): OutlineView {
  const { nav, status } = elements;
  let rows: OutlineRow[] = [];
  let marks: readonly OutlineMark[] = [];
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
      marks = [];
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
      marks = outlineMarks(rows.map((row) => offsetOf(row.destination)));
    },
    follow(position) {
      const index = currentOutlineIndex(marks, position);
      const next = index === undefined ? undefined : rows[index];
      if (next === currentRow) return;
      currentRow?.button.removeAttribute('aria-current');
      next?.button.setAttribute('aria-current', 'location');
      currentRow = next;
      reveal();
    },
  };
}
