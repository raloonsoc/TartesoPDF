import { type LinkDestination, linkDisplayRect } from './links-model.ts';
import { displayPointToPage } from './page-geometry.ts';
import type { Viewer } from './viewer-types.ts';

const DESTINATION_MARGIN = 24;

type DestinationStage = {
  readonly clientHeight: number;
  readonly clientWidth: number;
  scrollLeft: number;
  scrollTop: number;
};

export type DestinationViewer = Pick<
  Viewer,
  | 'fitPage'
  | 'fitWidth'
  | 'getPageGeometry'
  | 'getPageMetrics'
  | 'getZoom'
  | 'scrollToPage'
  | 'scrollToPagePoint'
  | 'setZoom'
> & {
  readonly getStage: () => DestinationStage;
};

function isFitDestination(destination: LinkDestination): boolean {
  return (
    destination.kind === undefined &&
    destination.left === undefined &&
    destination.top === undefined &&
    destination.zoom === undefined &&
    destination.right === undefined &&
    destination.bottom === undefined
  );
}

function fitDestinationHeight(viewer: DestinationViewer, destination: LinkDestination): void {
  const metrics = viewer.getPageMetrics(destination.pageIndex);
  if (metrics === undefined) return;
  const zoom = viewer.getZoom();
  if (zoom <= 0 || metrics.height <= 0) return;
  const stage = viewer.getStage();
  const available = Math.max(64, stage.clientHeight - DESTINATION_MARGIN * 2);
  const pageHeightAtZoom = metrics.height / zoom;
  if (pageHeightAtZoom <= 0) return;
  viewer.setZoom(available / pageHeightAtZoom);
}

function fitDestinationRect(viewer: DestinationViewer, destination: LinkDestination): void {
  if (
    destination.left === undefined ||
    destination.bottom === undefined ||
    destination.right === undefined ||
    destination.top === undefined
  ) {
    return;
  }
  if (!(destination.right > destination.left) || !(destination.top > destination.bottom)) return;
  const metrics = viewer.getPageMetrics(destination.pageIndex);
  if (metrics === undefined) return;
  const zoom = viewer.getZoom();
  if (zoom <= 0 || metrics.width <= 0 || metrics.height <= 0) return;
  const geometry = viewer.getPageGeometry(destination.pageIndex);
  const display = linkDisplayRect(geometry, {
    left: destination.left,
    bottom: destination.bottom,
    right: destination.right,
    top: destination.top,
  });
  const fractionWidth = display.right - display.left;
  const fractionHeight = display.bottom - display.top;
  if (!(fractionWidth > 0) || !(fractionHeight > 0)) return;
  const stage = viewer.getStage();
  const availableWidth = Math.max(64, stage.clientWidth - DESTINATION_MARGIN * 2);
  const availableHeight = Math.max(64, stage.clientHeight - DESTINATION_MARGIN * 2);
  const pageWidthAtZoom = metrics.width / zoom;
  const pageHeightAtZoom = metrics.height / zoom;
  const targetZoom = Math.min(
    availableWidth / (pageWidthAtZoom * fractionWidth),
    availableHeight / (pageHeightAtZoom * fractionHeight),
  );
  viewer.setZoom(targetZoom);
}

function scrollToRectTopLeft(viewer: DestinationViewer, destination: LinkDestination): boolean {
  if (
    destination.left === undefined ||
    destination.bottom === undefined ||
    destination.right === undefined ||
    destination.top === undefined ||
    !(destination.right > destination.left) ||
    !(destination.top > destination.bottom)
  ) {
    return false;
  }
  const geometry = viewer.getPageGeometry(destination.pageIndex);
  const display = linkDisplayRect(geometry, {
    left: destination.left,
    bottom: destination.bottom,
    right: destination.right,
    top: destination.top,
  });
  const point = displayPointToPage(geometry, display.left, display.top);
  viewer.scrollToPagePoint(destination.pageIndex, point.x, point.y, 'top-left');
  return true;
}

export function applyLinkDestination(
  viewer: DestinationViewer,
  destination: LinkDestination,
): void {
  const page = destination.pageIndex;
  const cropBox = viewer.getPageGeometry(page).cropBox;
  if (destination.kind === 'FitR') {
    fitDestinationRect(viewer, destination);
    if (!scrollToRectTopLeft(viewer, destination)) {
      if (destination.left !== undefined || destination.top !== undefined) {
        const x = destination.left ?? cropBox.left;
        const y = destination.top ?? cropBox.top;
        viewer.scrollToPagePoint(page, x, y, 'top-left');
      } else {
        viewer.scrollToPage(page);
      }
    }
  } else if (destination.kind === 'FitH') {
    viewer.fitWidth(page);
    viewer.scrollToPagePoint(page, cropBox.left, destination.top ?? cropBox.top, 'top-left');
  } else if (destination.kind === 'FitV') {
    fitDestinationHeight(viewer, destination);
    viewer.scrollToPagePoint(page, destination.left ?? cropBox.left, cropBox.top, 'top-left');
  } else if (isFitDestination(destination)) {
    viewer.fitPage(page);
    viewer.scrollToPage(page);
  } else {
    const stage = viewer.getStage();
    const currentLeft = stage.scrollLeft;
    if (destination.zoom !== undefined && destination.zoom > 0) {
      viewer.setZoom(destination.zoom);
    }
    if (destination.left !== undefined || destination.top !== undefined) {
      const x = destination.left ?? cropBox.left;
      const y = destination.top ?? cropBox.top;
      viewer.scrollToPagePoint(page, x, y, 'top-left');
    } else {
      viewer.scrollToPage(page);
    }
    if (destination.left === undefined) stage.scrollLeft = currentLeft;
  }
}

export type DestinationNavigator = {
  navigateTo(destination: LinkDestination): void;
  resume(): void;
  reset(): void;
};

type NavigatingViewer = DestinationViewer &
  Pick<Viewer, 'getDocument' | 'hasPageGeometry' | 'notify'>;

export function createDestinationNavigator(
  viewer: NavigatingViewer,
  onArrive: (destination: LinkDestination) => void,
): DestinationNavigator {
  let pending: LinkDestination | undefined;

  function arrive(destination: LinkDestination): void {
    pending = undefined;
    applyLinkDestination(viewer, destination);
    onArrive(destination);
  }

  return {
    navigateTo(destination) {
      const documentInfo = viewer.getDocument();
      if (documentInfo === undefined) return;
      const { pageIndex } = destination;
      if (!Number.isInteger(pageIndex) || pageIndex < 0 || pageIndex >= documentInfo.pageCount) {
        pending = undefined;
        viewer.notify('El destino no pertenece a este documento');
        return;
      }
      if (viewer.hasPageGeometry(pageIndex)) {
        arrive(destination);
        return;
      }
      pending = destination;
      viewer.scrollToPage(pageIndex);
      onArrive(destination);
    },
    resume() {
      if (pending !== undefined && viewer.hasPageGeometry(pending.pageIndex)) arrive(pending);
    },
    reset() {
      pending = undefined;
    },
  };
}
