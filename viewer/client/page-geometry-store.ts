import type { RenderedPage } from './api.ts';
import type { PageSize } from './layout.ts';
import { defaultPageGeometry, type PageGeometry, samePageGeometry } from './page-geometry.ts';

export const DEFAULT_PAGE_SIZE: PageSize = { widthPoints: 595.28, heightPoints: 841.89 };

export class PageGeometryStore {
  private readonly knownSizes = new Map<number, PageSize>();
  private readonly knownGeometry = new Map<number, PageGeometry>();
  private fallbackSize: PageSize = DEFAULT_PAGE_SIZE;

  reset(): void {
    this.knownSizes.clear();
    this.knownGeometry.clear();
    this.fallbackSize = DEFAULT_PAGE_SIZE;
  }

  sizeFor(page: number): PageSize {
    return this.knownSizes.get(page) ?? this.fallbackSize;
  }

  hasGeometry(page: number): boolean {
    return this.knownGeometry.has(page);
  }

  geometryFor(page: number): PageGeometry {
    const known = this.knownGeometry.get(page);
    if (known !== undefined) return known;
    const size = this.sizeFor(page);
    return defaultPageGeometry(size.widthPoints, size.heightPoints);
  }

  sizes(count: number): PageSize[] {
    const sizes: PageSize[] = [];
    for (let index = 0; index < count; index += 1) sizes.push(this.sizeFor(index));
    return sizes;
  }

  apply(page: number, rendered: RenderedPage): boolean {
    const wasKnown = this.knownGeometry.has(page);
    const previous = this.sizeFor(page);
    const previousGeometry = this.geometryFor(page);
    const actual: PageSize = {
      widthPoints: rendered.widthPoints,
      heightPoints: rendered.heightPoints,
    };
    this.knownSizes.set(page, actual);
    this.knownGeometry.set(page, rendered.geometry);
    let changed =
      !wasKnown ||
      Math.abs(previous.widthPoints - actual.widthPoints) > 0.01 ||
      Math.abs(previous.heightPoints - actual.heightPoints) > 0.01 ||
      !samePageGeometry(previousGeometry, rendered.geometry);
    if (this.knownSizes.size === 1) {
      if (
        Math.abs(this.fallbackSize.widthPoints - actual.widthPoints) > 0.01 ||
        Math.abs(this.fallbackSize.heightPoints - actual.heightPoints) > 0.01
      ) {
        this.fallbackSize = actual;
        changed = true;
      }
    }
    return changed;
  }
}
