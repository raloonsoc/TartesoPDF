export type OrderedRange = {
  readonly start: number;
  readonly end: number;
  readonly order: number;
};

export type RangeIndexSegment<T extends OrderedRange> = {
  readonly start: number;
  readonly end: number;
  readonly entry: T;
};

export type RangeIndex<T extends OrderedRange> = {
  readonly segments: readonly RangeIndexSegment<T>[];
};

function hasHigherPriority<T extends OrderedRange>(first: T, second: T): boolean {
  if (first.order !== second.order) return first.order > second.order;
  return first.end > second.end;
}

class RangeHeap<T extends OrderedRange> {
  private readonly items: T[] = [];

  get size(): number {
    return this.items.length;
  }

  peek(): T | undefined {
    return this.items[0];
  }

  push(entry: T): void {
    const items = this.items;
    items.push(entry);
    let index = items.length - 1;
    while (index > 0) {
      const parentIndex = (index - 1) >> 1;
      const parent = items[parentIndex];
      const current = items[index];
      if (parent === undefined || current === undefined) break;
      if (!hasHigherPriority(current, parent)) break;
      items[index] = parent;
      items[parentIndex] = current;
      index = parentIndex;
    }
  }

  pop(): T | undefined {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (top === undefined || last === undefined || items.length === 0) return top;
    items[0] = last;
    let index = 0;
    for (;;) {
      const leftIndex = index * 2 + 1;
      const rightIndex = leftIndex + 1;
      const left = items[leftIndex];
      const right = items[rightIndex];
      if (left === undefined) break;
      let childIndex = leftIndex;
      let child = left;
      if (right !== undefined && hasHigherPriority(right, left)) {
        childIndex = rightIndex;
        child = right;
      }
      const current = items[index];
      if (current === undefined || !hasHigherPriority(child, current)) break;
      items[index] = child;
      items[childIndex] = current;
      index = childIndex;
    }
    return top;
  }
}

export function buildRangeIndex<T extends OrderedRange>(ranges: readonly T[]): RangeIndex<T> {
  const valid = ranges.filter((entry) => entry.end >= entry.start);
  if (valid.length === 0) return { segments: [] };
  valid.sort((first, second) => first.start - second.start || first.order - second.order);
  const heap = new RangeHeap<T>();
  const segments: RangeIndexSegment<T>[] = [];
  let nextRange = 0;
  let cursor = valid[0]?.start ?? 0;
  while (nextRange < valid.length || heap.size > 0) {
    while (nextRange < valid.length) {
      const candidate = valid[nextRange];
      if (candidate === undefined || candidate.start > cursor) break;
      heap.push(candidate);
      nextRange += 1;
    }
    while (heap.size > 0) {
      const top = heap.peek();
      if (top === undefined || top.end >= cursor) break;
      heap.pop();
    }
    if (heap.size === 0) {
      if (nextRange >= valid.length) break;
      const next = valid[nextRange];
      if (next === undefined) break;
      cursor = next.start;
      continue;
    }
    const winner = heap.peek();
    if (winner === undefined) break;
    let nextCursor = winner.end + 1;
    const upcoming = valid[nextRange];
    if (upcoming !== undefined && upcoming.start < nextCursor) {
      nextCursor = upcoming.start;
    }
    const last = segments[segments.length - 1];
    if (last !== undefined && last.entry === winner && last.end + 1 === cursor) {
      segments[segments.length - 1] = { start: last.start, end: nextCursor - 1, entry: winner };
    } else {
      segments.push({ start: cursor, end: nextCursor - 1, entry: winner });
    }
    cursor = nextCursor;
  }
  return { segments };
}

export function lookupRangeIndex<T extends OrderedRange>(
  index: RangeIndex<T>,
  value: number,
): T | undefined {
  const segments = index.segments;
  let low = 0;
  let high = segments.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const segment = segments[middle];
    if (segment !== undefined && segment.start <= value) low = middle + 1;
    else high = middle;
  }
  const candidate = segments[low - 1];
  if (candidate === undefined || value > candidate.end) return undefined;
  return candidate.entry;
}

export function overlapsRangeIndex<T extends OrderedRange>(
  index: RangeIndex<T>,
  low: number,
  high: number,
): boolean {
  if (low > high) return false;
  const segments = index.segments;
  let left = 0;
  let right = segments.length;
  while (left < right) {
    const middle = (left + right) >> 1;
    const segment = segments[middle];
    if (segment !== undefined && segment.start <= high) left = middle + 1;
    else right = middle;
  }
  const candidate = segments[left - 1];
  return candidate !== undefined && candidate.end >= low;
}
