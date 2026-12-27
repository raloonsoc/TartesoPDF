export const SIGNIFICANT_WEST = 1;
export const SIGNIFICANT_EAST = 2;
export const SIGNIFICANT_NORTH = 4;
export const SIGNIFICANT_SOUTH = 8;
export const SIGNIFICANT_NORTHWEST = 16;
export const SIGNIFICANT_NORTHEAST = 32;
export const SIGNIFICANT_SOUTHWEST = 64;
export const SIGNIFICANT_SOUTHEAST = 128;
export const NEIGHBORS = 0xff;
export const NEGATIVE_WEST = 1 << 8;
export const NEGATIVE_EAST = 1 << 9;
export const NEGATIVE_NORTH = 1 << 10;
export const NEGATIVE_SOUTH = 1 << 11;
export const SIGNIFICANT = 1 << 12;
export const VISITED = 1 << 13;
export const REFINED = 1 << 14;
export const NEGATIVE = 1 << 15;

export const SIGN_FLIP = 32;
export const REFINEMENT_ALONE = 14;
export const REFINEMENT_NEIGHBORS = 15;
export const REFINEMENT_AGAIN = 16;
export const RUN_CONTEXT = 17;
export const UNIFORM_CONTEXT = 18;
export const CONTEXT_COUNT = 19;

const SIGN_BASE = 9;

export const ZERO_CODING: readonly Uint8Array[] = [0, 1, 2, 3].map((orientation) =>
  Uint8Array.from({ length: 256 }, (_, flags) => zeroContext(orientation, flags)),
);

export const SIGN_CODING = Uint8Array.from({ length: 256 }, (_, key) => {
  const horizontal = clampSign(contribution(key, 0) + contribution(key, 1));
  const vertical = clampSign(contribution(key, 2) + contribution(key, 3));
  const flipped = horizontal < 0 || (horizontal === 0 && vertical < 0);
  const towards = flipped ? -vertical : vertical;
  const context = SIGN_BASE + (horizontal === 0 ? Math.abs(vertical) : 3 + towards);
  return flipped ? context | SIGN_FLIP : context;
});

function contribution(key: number, side: number): number {
  if (((key >> side) & 1) === 0) return 0;
  return ((key >> (side + 4)) & 1) === 0 ? 1 : -1;
}

function clampSign(value: number): number {
  return Math.max(-1, Math.min(1, value));
}

function zeroContext(orientation: number, flags: number): number {
  const count = (bits: number): number => {
    let total = 0;
    for (let rest = flags & bits; rest > 0; rest &= rest - 1) total += 1;
    return total;
  };
  let horizontal = count(SIGNIFICANT_WEST | SIGNIFICANT_EAST);
  let vertical = count(SIGNIFICANT_NORTH | SIGNIFICANT_SOUTH);
  const diagonal = count(
    SIGNIFICANT_NORTHWEST | SIGNIFICANT_NORTHEAST | SIGNIFICANT_SOUTHWEST | SIGNIFICANT_SOUTHEAST,
  );
  if (orientation === 3) return diagonalContext(diagonal, horizontal + vertical);
  if (orientation === 1) [horizontal, vertical] = [vertical, horizontal];
  if (horizontal === 2) return 8;
  if (horizontal === 1) return vertical > 0 ? 7 : diagonal > 0 ? 6 : 5;
  if (vertical === 2) return 4;
  if (vertical === 1) return 3;
  return Math.min(diagonal, 2);
}

function diagonalContext(diagonal: number, straight: number): number {
  if (diagonal >= 3) return 8;
  if (diagonal === 2) return straight > 0 ? 7 : 6;
  if (diagonal === 1) return 3 + Math.min(straight, 2);
  return Math.min(straight, 2);
}
