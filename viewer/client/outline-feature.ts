import { type Viewer, whenViewerReady } from './app.ts';
import { createChapterRail } from './chapter-rail.ts';
import { isAbortError, needElement } from './dom.ts';
import { type LinkDestination, parseOutlinePayload } from './links-model.ts';
import { type Arrival, createOutlineView, readingLine } from './outline-view.ts';
import { responseError } from './response-error.ts';

const SCROLL_ROUNDING = 1;

function initOutline(viewer: Viewer): void {
  const navigate = (destination: LinkDestination): void => viewer.navigateTo(destination);
  const outline = createOutlineView(
    { nav: needElement('outline-nav'), status: needElement('outline-status') },
    navigate,
  );
  const rail = createChapterRail(needElement('rail-chapters'), navigate);
  let controller: AbortController | undefined;
  let arrival: Arrival | undefined;

  function offsetOf(destination: LinkDestination): number | undefined {
    const page = viewer.getLayout()?.pages[destination.pageIndex];
    if (page === undefined) return undefined;
    if (destination.top === undefined) return page.top;
    const left = destination.left ?? viewer.getPageGeometry(destination.pageIndex).cropBox.left;
    const point = viewer.toPageCss(destination.pageIndex, left, destination.top);
    return page.top + Math.max(0, point?.y ?? 0);
  }

  function follow(): void {
    const { scrollTop, clientHeight } = viewer.getStage();
    if (arrival !== undefined && Math.abs(scrollTop - arrival.scrollTop) > SCROLL_ROUNDING) {
      arrival = undefined;
    }
    const position = readingLine(arrival, scrollTop, clientHeight);
    outline.follow(position);
    rail.follow(position);
  }

  function measure(): void {
    outline.measure(offsetOf);
    rail.measure(offsetOf, viewer.getLayout()?.contentHeight ?? 0);
    follow();
  }

  async function load(documentId: string): Promise<void> {
    const loading = new AbortController();
    controller = loading;
    outline.render({ kind: 'loading' });
    try {
      const response = await viewer.request(
        `/api/documents/${encodeURIComponent(documentId)}/outline`,
        loading.signal,
      );
      if (!response.ok) throw await responseError(response);
      const payload = parseOutlinePayload(await response.json());
      if (loading.signal.aborted) return;
      outline.render({ kind: 'ready', ...payload });
      rail.render(payload.entries);
      measure();
    } catch (error) {
      if (isAbortError(error) || loading.signal.aborted) return;
      outline.render({ kind: 'failed' });
    }
  }

  function handleDocument(documentInfo: { readonly id: string } | undefined): void {
    controller?.abort();
    controller = undefined;
    arrival = undefined;
    rail.render([]);
    if (documentInfo === undefined) outline.render({ kind: 'empty' });
    else void load(documentInfo.id);
  }

  viewer.onDocument(handleDocument);
  viewer.onScroll(follow);
  viewer.onArrive((destination) => {
    const position = offsetOf(destination);
    if (position !== undefined) arrival = { position, scrollTop: viewer.getStage().scrollTop };
    follow();
  });
  viewer.onLayout(measure);
  viewer.tabs.onChange(() => outline.reveal());
  handleDocument(viewer.getDocument());
}

void whenViewerReady().then(initOutline);
