import { type JpxBudget, releaseMemory, spendMemory, spendWork } from './jpx-budget.ts';
import type { Precinct, Tile } from './jpx-geometry.ts';
import type { Progression } from './jpx-markers.ts';

export type PacketVisitor = (precinct: Precinct, layer: number) => boolean;

const LAYER_RESOLUTION = 0;
const RESOLUTION_LAYER = 1;
const SELECT_WORK = 64;
const REFERENCE_BYTES = 16;

type Order = (left: Precinct, right: Precinct) => number;

const byResolution: Order = (left, right) =>
  left.resolution - right.resolution ||
  left.component - right.component ||
  left.index - right.index;

const ORDERS: readonly Order[] = [
  byResolution,
  byResolution,
  (left, right) =>
    left.resolution - right.resolution ||
    left.y - right.y ||
    left.x - right.x ||
    left.component - right.component ||
    left.index - right.index,
  (left, right) =>
    left.y - right.y ||
    left.x - right.x ||
    left.component - right.component ||
    left.resolution - right.resolution ||
    left.index - right.index,
  (left, right) =>
    left.component - right.component ||
    left.y - right.y ||
    left.x - right.x ||
    left.resolution - right.resolution ||
    left.index - right.index,
];

export function visitPackets(
  tile: Tile,
  progressions: readonly Progression[],
  layers: number,
  budget: JpxBudget,
  visit: PacketVisitor,
): boolean {
  for (const progression of progressions) {
    spendWork(budget, tile.precincts.length * SELECT_WORK);
    const bytes = tile.precincts.length * REFERENCE_BYTES;
    spendMemory(budget, bytes);
    const selected = tile.precincts.filter(
      (precinct) =>
        precinct.resolution >= progression.resolutionStart &&
        precinct.resolution < progression.resolutionEnd &&
        precinct.component >= progression.componentStart &&
        precinct.component < progression.componentEnd,
    );
    selected.sort(ORDERS[progression.order] ?? byResolution);
    const end = Math.min(layers, progression.layerEnd);
    const complete = visitOrdered(selected, progression.order, end, budget, visit);
    releaseMemory(budget, bytes);
    if (!complete) return false;
  }
  return true;
}

function visitOrdered(
  precincts: readonly Precinct[],
  order: number,
  layerEnd: number,
  budget: JpxBudget,
  visit: PacketVisitor,
): boolean {
  if (order === LAYER_RESOLUTION) {
    return visitLayers(precincts, 0, precincts.length, layerEnd, budget, visit);
  }
  if (order === RESOLUTION_LAYER) {
    for (let start = 0, end = 0; start < precincts.length; start = end) {
      const resolution = precincts[start]?.resolution;
      while (end < precincts.length && precincts[end]?.resolution === resolution) end += 1;
      if (!visitLayers(precincts, start, end, layerEnd, budget, visit)) return false;
    }
    return true;
  }
  for (const precinct of precincts) {
    while (precinct.nextLayer < layerEnd) {
      if (!visit(precinct, precinct.nextLayer)) return false;
    }
  }
  return true;
}

function visitLayers(
  precincts: readonly Precinct[],
  start: number,
  end: number,
  layerEnd: number,
  budget: JpxBudget,
  visit: PacketVisitor,
): boolean {
  let first = layerEnd;
  for (let index = start; index < end; index++) {
    first = Math.min(first, precincts[index]?.nextLayer ?? layerEnd);
  }
  for (let layer = first; layer < layerEnd; layer++) {
    spendWork(budget, end - start);
    for (let index = start; index < end; index++) {
      const precinct = precincts[index];
      if (precinct?.nextLayer === layer && !visit(precinct, layer)) return false;
    }
  }
  return true;
}
