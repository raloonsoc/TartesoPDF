import type { MatchSnippet } from './text-snippet.ts';

const MARK_STEPS = 400;

type SearchResultItem = MatchSnippet & {
  readonly page: number;
};

export type SearchResultsView = {
  clear(): void;
  append(items: readonly SearchResultItem[]): void;
  select(index: number): void;
  showHint(text: string): void;
  placeMarks(offsets: readonly number[], current: number, contentHeight: number): void;
};

function markPosition(offset: number, contentHeight: number): number {
  const fraction = Math.min(1, Math.max(0, offset / contentHeight));
  return Math.min(MARK_STEPS - 1, Math.floor(fraction * MARK_STEPS)) / MARK_STEPS;
}

export function resultMarks(offsets: readonly number[], contentHeight: number): readonly number[] {
  if (contentHeight <= 0) return [];
  return [...new Set(offsets.map((offset) => markPosition(offset, contentHeight)))];
}

export function createSearchResultsView(
  elements: {
    readonly list: ViewerElement;
    readonly hint: ViewerElement;
    readonly marks: ViewerElement;
  },
  onChoose: (index: number) => void,
): SearchResultsView {
  const { list, hint, marks } = elements;
  let rows: ViewerElement[] = [];
  let selected: ViewerElement | undefined;

  function buildRow(item: SearchResultItem, index: number): ViewerElement {
    const row = document.createElement('button');
    row.className = 'search-result';
    row.setAttribute('type', 'button');
    const text = document.createElement('span');
    const hit = document.createElement('strong');
    hit.textContent = item.hit;
    text.append(item.before, hit, item.after);
    const page = document.createElement('span');
    page.className = 'outline-page';
    page.textContent = String(item.page + 1);
    row.append(text, page);
    row.addEventListener('click', () => onChoose(index));
    return row;
  }

  function buildMark(position: number, isCurrent: boolean): ViewerElement {
    const mark = document.createElement('span');
    mark.className = isCurrent ? 'rail-mark is-current' : 'rail-mark';
    mark.style.setProperty('top', `${position * 100}%`);
    return mark;
  }

  return {
    clear() {
      rows = [];
      selected = undefined;
      list.textContent = '';
      marks.textContent = '';
      hint.hidden = true;
    },
    append(items) {
      const added = items.map((item, position) => buildRow(item, rows.length + position));
      rows.push(...added);
      list.append(...added);
    },
    select(index) {
      selected?.removeAttribute('aria-current');
      selected = rows[index];
      selected?.setAttribute('aria-current', 'true');
      selected?.scrollIntoView({ block: 'nearest' });
    },
    showHint(text) {
      hint.textContent = text;
      hint.hidden = text.length === 0;
    },
    placeMarks(offsets, current, contentHeight) {
      marks.textContent = '';
      marks.append(
        ...resultMarks(offsets, contentHeight).map((position) => buildMark(position, false)),
      );
      const offset = offsets[current];
      if (offset === undefined || contentHeight <= 0) return;
      marks.append(buildMark(markPosition(offset, contentHeight), true));
    },
  };
}
