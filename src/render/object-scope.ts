import {
  type BackdropBudget,
  createObjectBackdrop,
  type ObjectBackdrop,
  startObject,
} from '../raster/object-backdrop.ts';

export type ObjectScope = {
  depth: number;
  backdrop: ObjectBackdrop | undefined;
};

export function createObjectScope(): ObjectScope {
  return { depth: 0, backdrop: undefined };
}

export function beginObject(scope: ObjectScope): void {
  if (scope.depth === 0 && scope.backdrop !== undefined) startObject(scope.backdrop);
  scope.depth += 1;
}

export function endObject(scope: ObjectScope): void {
  if (scope.depth > 0) scope.depth -= 1;
}

export function objectBackdrop(
  scope: ObjectScope,
  width: number,
  budget: BackdropBudget,
): ObjectBackdrop | undefined {
  if (scope.depth === 0) return undefined;
  scope.backdrop ??= createObjectBackdrop(width, budget);
  return scope.backdrop;
}
