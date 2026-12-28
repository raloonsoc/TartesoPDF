export type PageBox = {
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
  readonly top: number;
};

export type PageRotation = 0 | 90 | 180 | 270;

export type PageGeometry = {
  readonly cropBox: PageBox;
  readonly rotation: PageRotation;
  readonly userUnit: number;
};

export type DisplayPoint = {
  readonly x: number;
  readonly y: number;
};

export type DisplayRect = {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
};

export function defaultPageGeometry(widthPoints: number, heightPoints: number): PageGeometry {
  return {
    cropBox: {
      left: 0,
      bottom: 0,
      right: Math.max(1, widthPoints),
      top: Math.max(1, heightPoints),
    },
    rotation: 0,
    userUnit: 1,
  };
}

function boxWidth(geometry: PageGeometry): number {
  const width = geometry.cropBox.right - geometry.cropBox.left;
  return Number.isFinite(width) && width > 0 ? width : 1;
}

function boxHeight(geometry: PageGeometry): number {
  const height = geometry.cropBox.top - geometry.cropBox.bottom;
  return Number.isFinite(height) && height > 0 ? height : 1;
}

export function pagePointToDisplay(geometry: PageGeometry, x: number, y: number): DisplayPoint {
  const box = geometry.cropBox;
  const width = boxWidth(geometry);
  const height = boxHeight(geometry);
  switch (geometry.rotation) {
    case 90:
      return { x: (y - box.bottom) / height, y: (x - box.left) / width };
    case 180:
      return { x: (box.right - x) / width, y: (y - box.bottom) / height };
    case 270:
      return { x: (box.top - y) / height, y: (box.right - x) / width };
    default:
      return { x: (x - box.left) / width, y: (box.top - y) / height };
  }
}

export function displayPointToPage(
  geometry: PageGeometry,
  xFraction: number,
  yFraction: number,
): DisplayPoint {
  const box = geometry.cropBox;
  const width = boxWidth(geometry);
  const height = boxHeight(geometry);
  switch (geometry.rotation) {
    case 90:
      return {
        x: box.left + yFraction * width,
        y: box.bottom + xFraction * height,
      };
    case 180:
      return {
        x: box.right - xFraction * width,
        y: box.bottom + yFraction * height,
      };
    case 270:
      return {
        x: box.right - yFraction * width,
        y: box.top - xFraction * height,
      };
    default:
      return {
        x: box.left + xFraction * width,
        y: box.top - yFraction * height,
      };
  }
}

export function pageRectToDisplay(
  geometry: PageGeometry,
  rect: {
    readonly left: number;
    readonly bottom: number;
    readonly right: number;
    readonly top: number;
  },
): DisplayRect {
  const corners = [
    pagePointToDisplay(geometry, rect.left, rect.bottom),
    pagePointToDisplay(geometry, rect.right, rect.bottom),
    pagePointToDisplay(geometry, rect.left, rect.top),
    pagePointToDisplay(geometry, rect.right, rect.top),
  ];
  const xs = corners.map((point) => point.x);
  const ys = corners.map((point) => point.y);
  return {
    left: Math.min(...xs),
    top: Math.min(...ys),
    right: Math.max(...xs),
    bottom: Math.max(...ys),
  };
}

export function samePageGeometry(left: PageGeometry, right: PageGeometry): boolean {
  return (
    left.rotation === right.rotation &&
    Math.abs(left.userUnit - right.userUnit) < 0.000001 &&
    Math.abs(left.cropBox.left - right.cropBox.left) < 0.000001 &&
    Math.abs(left.cropBox.bottom - right.cropBox.bottom) < 0.000001 &&
    Math.abs(left.cropBox.right - right.cropBox.right) < 0.000001 &&
    Math.abs(left.cropBox.top - right.cropBox.top) < 0.000001
  );
}
