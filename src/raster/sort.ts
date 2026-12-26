export function sortEdgesByKey(order: Int32Array, keys: Float64Array, count: number): void {
  for (let start = (count >> 1) - 1; start >= 0; start--) {
    siftEdges(order, keys, start, count);
  }
  for (let end = count - 1; end > 0; end--) {
    swapEdges(order, keys, 0, end);
    siftEdges(order, keys, 0, end);
  }
}

function siftEdges(order: Int32Array, keys: Float64Array, root: number, count: number): void {
  let current = root;
  while (true) {
    let child = current * 2 + 1;
    if (child >= count) return;
    const right = child + 1;
    if (right < count && (keys[right] ?? 0) > (keys[child] ?? 0)) child = right;
    if ((keys[child] ?? 0) <= (keys[current] ?? 0)) return;
    swapEdges(order, keys, current, child);
    current = child;
  }
}

function swapEdges(order: Int32Array, keys: Float64Array, first: number, second: number): void {
  const orderSwap = order[first] ?? 0;
  order[first] = order[second] ?? 0;
  order[second] = orderSwap;
  const keySwap = keys[first] ?? 0;
  keys[first] = keys[second] ?? 0;
  keys[second] = keySwap;
}

export function sortEvents(
  values: Float64Array,
  edges: Int32Array,
  kinds: Int8Array,
  count: number,
): void {
  for (let start = (count >> 1) - 1; start >= 0; start--) {
    siftEvents(values, edges, kinds, start, count);
  }
  for (let end = count - 1; end > 0; end--) {
    swapEvents(values, edges, kinds, 0, end);
    siftEvents(values, edges, kinds, 0, end);
  }
}

function siftEvents(
  values: Float64Array,
  edges: Int32Array,
  kinds: Int8Array,
  root: number,
  count: number,
): void {
  let current = root;
  while (true) {
    let child = current * 2 + 1;
    if (child >= count) return;
    const right = child + 1;
    if (right < count && (values[right] ?? 0) > (values[child] ?? 0)) child = right;
    if ((values[child] ?? 0) <= (values[current] ?? 0)) return;
    swapEvents(values, edges, kinds, current, child);
    current = child;
  }
}

function swapEvents(
  values: Float64Array,
  edges: Int32Array,
  kinds: Int8Array,
  first: number,
  second: number,
): void {
  const valueSwap = values[first] ?? 0;
  values[first] = values[second] ?? 0;
  values[second] = valueSwap;
  const edgeSwap = edges[first] ?? 0;
  edges[first] = edges[second] ?? 0;
  edges[second] = edgeSwap;
  const kindSwap = kinds[first] ?? 0;
  kinds[first] = kinds[second] ?? 0;
  kinds[second] = kindSwap;
}

export function sortNumbers(values: Float64Array, count: number): void {
  for (let start = (count >> 1) - 1; start >= 0; start--) {
    siftNumbers(values, start, count);
  }
  for (let end = count - 1; end > 0; end--) {
    const swap = values[0] ?? 0;
    values[0] = values[end] ?? 0;
    values[end] = swap;
    siftNumbers(values, 0, end);
  }
}

function siftNumbers(values: Float64Array, root: number, count: number): void {
  let current = root;
  while (true) {
    let child = current * 2 + 1;
    if (child >= count) return;
    const right = child + 1;
    if (right < count && (values[right] ?? 0) > (values[child] ?? 0)) child = right;
    if ((values[child] ?? 0) <= (values[current] ?? 0)) return;
    const swap = values[current] ?? 0;
    values[current] = values[child] ?? 0;
    values[child] = swap;
    current = child;
  }
}
