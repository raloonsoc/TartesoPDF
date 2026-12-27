export type TagTree = {
  readonly widths: readonly number[];
  readonly offsets: readonly number[];
  readonly values: Int32Array;
  readonly known: Uint8Array;
};

export function tagTreeNodes(width: number, height: number): number {
  let nodes = 0;
  for (let w = width, h = height; ; w = Math.ceil(w / 2), h = Math.ceil(h / 2)) {
    nodes += w * h;
    if (w <= 1 && h <= 1) return nodes;
  }
}

export function createTagTree(width: number, height: number): TagTree {
  const widths: number[] = [];
  const offsets: number[] = [];
  let nodes = 0;
  for (let w = width, h = height; ; w = Math.ceil(w / 2), h = Math.ceil(h / 2)) {
    widths.push(w);
    offsets.push(nodes);
    nodes += w * h;
    if (w <= 1 && h <= 1) break;
  }
  return { widths, offsets, values: new Int32Array(nodes), known: new Uint8Array(nodes) };
}

export function decodeTagTree(
  tree: TagTree,
  x: number,
  y: number,
  threshold: number,
  readBit: () => number,
): boolean {
  const { widths, offsets, values, known } = tree;
  let low = 0;
  let node = 0;
  for (let level = widths.length - 1; level >= 0; level--) {
    node = (offsets[level] ?? 0) + (y >> level) * (widths[level] ?? 0) + (x >> level);
    low = Math.max(low, values[node] ?? 0);
    while (low < threshold && known[node] === 0) {
      if (readBit() === 1) known[node] = 1;
      else low += 1;
    }
    values[node] = low;
  }
  return low < threshold && known[node] === 1;
}
