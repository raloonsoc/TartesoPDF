import { releaseTransparencyBytes, type TransparencyBudget } from '../raster/transparency.ts';

export type MaskReservation = {
  current: number;
  readonly saved: number[];
};

export function createMaskReservation(): MaskReservation {
  return { current: 0, saved: [] };
}

export function saveMasks(reservation: MaskReservation): void {
  reservation.saved.push(reservation.current);
  reservation.current = 0;
}

export function restoreMasks(reservation: MaskReservation, budget: TransparencyBudget): void {
  const saved = reservation.saved.pop();
  if (saved === undefined) return;
  replaceMask(reservation, budget, saved);
}

export function replaceMask(
  reservation: MaskReservation,
  budget: TransparencyBudget,
  bytes: number,
): void {
  releaseTransparencyBytes(budget, reservation.current);
  reservation.current = bytes;
}

export function releaseMasks(reservation: MaskReservation, budget: TransparencyBudget): void {
  while (reservation.saved.length > 0) restoreMasks(reservation, budget);
  replaceMask(reservation, budget, 0);
}
