import {
  type BackdropBudget,
  createObjectBackdrop,
  type ObjectBackdrop,
  releaseObjectBackdrop,
  startObject,
} from '../raster/object-backdrop.ts';

export type ObjectScope = {
  depth: number;
  backdrop: ObjectBackdrop | 'unavailable' | undefined;
};

export function createObjectScope(): ObjectScope {
  return { depth: 0, backdrop: undefined };
}

export function beginObject(scope: ObjectScope): void {
  if (scope.depth === 0) startNextObject(scope);
  scope.depth += 1;
}

export function separateObject(scope: ObjectScope): void {
  if (scope.depth === 1) startNextObject(scope);
}

export function endObject(scope: ObjectScope): void {
  if (scope.depth > 0) scope.depth -= 1;
}

export function suspendObject(scope: ObjectScope): () => void {
  const { depth } = scope;
  scope.depth = 0;
  return () => {
    scope.depth = depth;
  };
}

export function objectBackdrop(
  scope: ObjectScope,
  width: number,
  height: number,
  budget: BackdropBudget,
): ObjectBackdrop | 'unavailable' | undefined {
  if (scope.depth === 0) return undefined;
  scope.backdrop ??= createObjectBackdrop(width, height, budget) ?? 'unavailable';
  return scope.backdrop;
}

export function releaseObjectScope(scope: ObjectScope, budget: BackdropBudget): void {
  if (scope.backdrop === undefined || scope.backdrop === 'unavailable') return;
  releaseObjectBackdrop(scope.backdrop, budget);
  scope.backdrop = undefined;
}

function startNextObject(scope: ObjectScope): void {
  if (scope.backdrop !== undefined && scope.backdrop !== 'unavailable') startObject(scope.backdrop);
}
