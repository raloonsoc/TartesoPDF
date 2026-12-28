import { ROW_FIELDS } from './clip-mask.ts';
import type { Clip } from './clip-region.ts';
import type { Rectangle } from './clip-rectangle.ts';
import type { WorkCharge } from './coverage.ts';
import { RasterError } from './raster-error.ts';

export const MAX_CLIP_MASK_PIXELS = 16 * 1024 * 1024;
export const MAX_CLIP_BUDGET_BYTES = 256 * 1024 * 1024;
export const MAX_CLIP_BUDGET_WORK = 2 ** 35;

export const CHARGE_BATCH = 65_536;

const BYTES_PER_MASK_PIXEL = 4;
const BYTES_PER_MASK_ROW = ROW_FIELDS * 4;

type RecentIntersection = {
  readonly base: Clip | undefined;
  readonly width: number;
  readonly height: number;
  readonly rectangle: Rectangle;
  readonly clip: Clip;
  readonly bytes: number;
  chargedDepth: number;
  holderDepth: number | undefined;
};

type Reservation = {
  readonly bytes: number;
  depth: number;
};

type HeldBytes = {
  readonly bytes: number;
  readonly chargedDepth: number;
  readonly holderDepth: number;
};

export type ClipBudget = {
  remainingMaskBytes: number;
  remainingWork: number;
  readonly charge?: WorkCharge | undefined;
  recent?: RecentIntersection | undefined;
  readonly scopes: number[];
  held: HeldBytes[];
  readonly reservations: WeakMap<Float32Array, Reservation>;
};

export function createClipBudget(charge?: WorkCharge): ClipBudget {
  return {
    remainingMaskBytes: MAX_CLIP_BUDGET_BYTES,
    remainingWork: MAX_CLIP_BUDGET_WORK,
    charge,
    scopes: [],
    held: [],
    reservations: new WeakMap(),
  };
}

export function openClipScope(budget: ClipBudget): number {
  return budget.scopes.push(budget.remainingMaskBytes);
}

export function closeClipScope(budget: ClipBudget, scope: number): void {
  const depth = scope - 1;
  const remaining = budget.scopes[depth];
  if (remaining === undefined) return;
  budget.scopes.length = depth;
  budget.remainingMaskBytes = remaining;
  const held = budget.held;
  budget.held = [];
  for (const entry of held) {
    if (entry.chargedDepth > depth) continue;
    if (entry.holderDepth > depth) refund(budget, entry.bytes, entry.chargedDepth);
    else budget.held.push(entry);
  }
  keepRecent(budget, depth);
}

function keepRecent(budget: ClipBudget, depth: number): void {
  const recent = budget.recent;
  if (recent === undefined) return;
  const baseMask = recent.base?.mask;
  if (baseMask !== undefined && (budget.reservations.get(baseMask)?.depth ?? 0) > depth) {
    budget.recent = undefined;
    return;
  }
  if (recent.holderDepth !== undefined && recent.holderDepth > depth) {
    recent.holderDepth = undefined;
  }
  if (recent.bytes === 0 || recent.chargedDepth <= depth) return;
  budget.remainingMaskBytes -= recent.bytes;
  recent.chargedDepth = depth;
  const { mask } = recent.clip;
  const reservation = mask === undefined ? undefined : budget.reservations.get(mask);
  if (reservation !== undefined) reservation.depth = depth;
}

function refund(budget: ClipBudget, bytes: number, chargedDepth: number): void {
  budget.remainingMaskBytes += bytes;
  for (let scope = chargedDepth; scope < budget.scopes.length; scope++) {
    budget.scopes[scope] = (budget.scopes[scope] ?? 0) + bytes;
  }
}

export function findRecent(
  budget: ClipBudget | undefined,
  base: Clip | undefined,
  width: number,
  height: number,
  rectangle: Rectangle,
): Clip | undefined {
  const recent = budget?.recent;
  if (budget === undefined || recent === undefined) return undefined;
  if (recent.base !== base || recent.width !== width || recent.height !== height) return undefined;
  const { left, top, right, bottom } = recent.rectangle;
  if (left !== rectangle.left || top !== rectangle.top) return undefined;
  if (right !== rectangle.right || bottom !== rectangle.bottom) return undefined;
  recent.holderDepth = Math.min(recent.holderDepth ?? budget.scopes.length, budget.scopes.length);
  return recent.clip;
}

export function storeRecent(
  budget: ClipBudget,
  entry: Pick<RecentIntersection, 'base' | 'width' | 'height' | 'rectangle' | 'clip'>,
): void {
  forgetRecent(budget);
  const { mask } = entry.clip;
  const owns = mask !== undefined && mask !== entry.base?.mask;
  const depth = budget.scopes.length;
  budget.recent = {
    ...entry,
    bytes: owns ? (budget.reservations.get(mask)?.bytes ?? 0) : 0,
    chargedDepth: depth,
    holderDepth: depth,
  };
}

export function forgetRecent(budget: ClipBudget): void {
  const recent = budget.recent;
  budget.recent = undefined;
  if (recent === undefined || recent.bytes === 0) return;
  const { bytes, chargedDepth, holderDepth } = recent;
  if (holderDepth === undefined) refund(budget, bytes, chargedDepth);
  else budget.held.push({ bytes, chargedDepth, holderDepth });
}

export function releaseMask(budget: ClipBudget | undefined, mask: Float32Array | undefined): void {
  if (budget === undefined || mask === undefined) return;
  const recent = budget.recent;
  if (recent !== undefined && (recent.base?.mask === mask || recent.clip.mask === mask)) {
    const shared = recent.clip.mask === mask && recent.bytes > 0;
    forgetRecent(budget);
    if (shared) return;
  }
  const reservation = budget.reservations.get(mask);
  if (reservation !== undefined) refund(budget, reservation.bytes, reservation.depth);
}

export function reserveCanvasBytes(budget: ClipBudget, bytes: number): boolean {
  if (bytes > budget.remainingMaskBytes) return false;
  budget.remainingMaskBytes -= bytes;
  for (let scope = 0; scope < budget.scopes.length; scope++) {
    budget.scopes[scope] = (budget.scopes[scope] ?? 0) - bytes;
  }
  return true;
}

export function releaseCanvasBytes(budget: ClipBudget, bytes: number): void {
  refund(budget, bytes, 0);
}

export function chargeClipWork(budget: ClipBudget | undefined, units: number): void {
  if (budget === undefined) return;
  if (units > budget.remainingWork) {
    budget.remainingWork = 0;
    throw new RasterError('Se agotó el presupuesto de trabajo de recortes de la página');
  }
  budget.remainingWork -= units;
  budget.charge?.(units);
}

export function allocateMask(
  width: number,
  height: number,
  work: number,
  budget: ClipBudget | undefined,
): Float32Array {
  const pixels = width * height;
  if (
    !Number.isSafeInteger(pixels) ||
    pixels <= 0 ||
    pixels > MAX_CLIP_MASK_PIXELS ||
    !Number.isSafeInteger(work)
  ) {
    throw new RasterError(`El recorte supera el tope de ${MAX_CLIP_MASK_PIXELS} píxeles`);
  }
  if (budget === undefined) return new Float32Array(pixels);
  const bytes = pixels * BYTES_PER_MASK_PIXEL + height * BYTES_PER_MASK_ROW;
  if (bytes > budget.remainingMaskBytes) forgetRecent(budget);
  if (bytes > budget.remainingMaskBytes) {
    throw new RasterError('Se agotó el presupuesto de memoria de recortes de la página');
  }
  if (work < 0 || work > budget.remainingWork) {
    throw new RasterError('Se agotó el presupuesto de trabajo de recortes de la página');
  }
  budget.remainingWork -= work;
  budget.charge?.(work);
  budget.remainingMaskBytes -= bytes;
  const mask = new Float32Array(pixels);
  budget.reservations.set(mask, { bytes, depth: budget.scopes.length });
  return mask;
}
