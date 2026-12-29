import type { LinkDestination, OutlineEntryData } from './links-model.ts';

export const MAX_CHAPTERS = 60;
const SEGMENT_GAP = 2;

type Chapter = {
  readonly title: string;
  readonly destination: LinkDestination;
};

type ChapterSegment = {
  readonly index: number;
  readonly start: number;
  readonly end: number;
};

export type ChapterRail = {
  render(entries: readonly OutlineEntryData[]): void;
  measure(
    offsetOf: (destination: LinkDestination) => number | undefined,
    contentHeight: number,
  ): void;
  follow(scrollTop: number): void;
};

function chaptersToDepth(entries: readonly OutlineEntryData[], depth: number): Chapter[] {
  const chapters: Chapter[] = [];
  for (const { title, destination, children } of entries) {
    if (destination !== undefined) chapters.push({ title: title.trim(), destination });
    if (depth > 0) chapters.push(...chaptersToDepth(children, depth - 1));
    if (chapters.length > MAX_CHAPTERS) break;
  }
  return chapters;
}

export function chooseChapters(entries: readonly OutlineEntryData[]): readonly Chapter[] {
  let chosen: readonly Chapter[] = [];
  let level = entries;
  for (let depth = 0; level.length > 0; depth += 1) {
    const chapters = chaptersToDepth(entries, depth);
    if (chapters.length > MAX_CHAPTERS) break;
    chosen = chapters;
    level = level.flatMap((entry) => entry.children);
  }
  return chosen;
}

export function chapterSegments(
  offsets: readonly (number | undefined)[],
  contentHeight: number,
): readonly ChapterSegment[] {
  if (contentHeight <= 0) return [];
  const starts = new Map<number, number>();
  for (const [index, offset] of offsets.entries()) {
    if (offset === undefined || starts.has(offset)) continue;
    starts.set(offset, index);
  }
  const sorted = [...starts].sort(([left], [right]) => left - right);
  return sorted.map(([offset, index], position) => ({
    index,
    start: offset / contentHeight,
    end: (sorted[position + 1]?.[0] ?? contentHeight) / contentHeight,
  }));
}

export function createChapterRail(
  container: ViewerElement,
  onNavigate: (destination: LinkDestination) => void,
): ChapterRail {
  let chapters: readonly Chapter[] = [];
  let buttons: readonly ViewerElement[] = [];
  let segments: readonly ChapterSegment[] = [];
  let contentHeight = 0;

  function buildButton({ title, destination }: Chapter): ViewerElement {
    const button = document.createElement('button');
    button.className = 'rail-chapter';
    button.setAttribute('type', 'button');
    const label = document.createElement('span');
    label.className = 'rail-label';
    label.textContent = `${title || '(Sin título)'} · ${destination.pageIndex + 1}`;
    button.append(label);
    button.addEventListener('click', () => onNavigate(destination));
    return button;
  }

  return {
    render(entries) {
      chapters = chooseChapters(entries);
      buttons = chapters.map(buildButton);
      segments = [];
      container.textContent = '';
      container.classList.toggle('is-empty', buttons.length === 0);
      container.append(...buttons);
    },
    measure(offsetOf, height) {
      contentHeight = height;
      segments = chapterSegments(
        chapters.map(({ destination }) => offsetOf(destination)),
        height,
      );
      for (const button of buttons) button.hidden = true;
      for (const { index, start, end } of segments) {
        const button = buttons[index];
        if (button === undefined) continue;
        button.hidden = false;
        button.style.setProperty('top', `${start * 100}%`);
        button.style.setProperty(
          'height',
          `max(${SEGMENT_GAP}px, calc(${(end - start) * 100}% - ${SEGMENT_GAP}px))`,
        );
      }
    },
    follow(scrollTop) {
      const position = contentHeight > 0 ? scrollTop / contentHeight : 0;
      for (const { index, start, end } of segments) {
        const button = buttons[index];
        if (button === undefined) continue;
        const isCurrent = start <= position && position < end;
        button.classList.toggle('is-read', end <= position);
        button.classList.toggle('is-current', isCurrent);
        if (isCurrent) button.setAttribute('aria-current', 'location');
        else button.removeAttribute('aria-current');
      }
    },
  };
}
