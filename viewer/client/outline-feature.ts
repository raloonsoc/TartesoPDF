import { type Viewer, whenViewerReady } from './app.ts';
import { createChapterRail } from './chapter-rail.ts';
import { isAbortError, needElement } from './dom.ts';
import { type LinkDestination, parseOutlinePayload } from './links-model.ts';
import { createOutlineView, readingLine } from './outline-view.ts';
import { responseError } from './response-error.ts';

function initOutline(viewer: Viewer): void {
  const navigate = (destination: LinkDestination): void => viewer.navigateTo(destination);
  const outline = createOutlineView(
    { nav: needElement('outline-nav'), status: needElement('outline-status') },
    navigate,
  );
  const rail = createChapterRail(needElement('rail-chapters'), navigate);
  let controller: AbortController | undefined;
  let offsets: (number | undefined)[] = [];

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
    const position = readingLine(offsets, scrollTop, clientHeight);
    outline.follow(position);
    rail.follow(position);
  }

  function measure(): void {
    offsets = [];
    outline.measure((destination) => {
      const offset = offsetOf(destination);
      offsets.push(offset);
      return offset;
    });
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
    rail.render([]);
    if (documentInfo === undefined) outline.render({ kind: 'empty' });
    else void load(documentInfo.id);
  }

  viewer.onDocument(handleDocument);
  viewer.onScroll(follow);
  viewer.onLayout(measure);
  viewer.tabs.onChange(() => outline.reveal());
  handleDocument(viewer.getDocument());
}

void whenViewerReady().then(initOutline);
