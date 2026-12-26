export const PathVerb = { move: 0, line: 1, quadratic: 2, cubic: 3, close: 4 } as const;

export type Outline = {
  readonly verbs: Uint8Array;
  readonly points: Float64Array;
};
