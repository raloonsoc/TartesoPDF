import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { StoredViewerDocument } from './document-store.ts';
import type { EnginePool } from './engine-pool.ts';
import { finalize } from './http.ts';

export type FeatureRouteContext = {
  readonly request: Request;
  readonly url: URL;
  readonly documentId: string;
  readonly document: StoredViewerDocument;
  readonly engine: EnginePool;
};

export type FeatureRouteHandler = (
  context: FeatureRouteContext,
) => Response | Promise<Response | undefined> | undefined;

export class ViewerServerError extends Error {
  override readonly name = 'ViewerServerError';
}

function isFeatureModule(value: unknown): value is { readonly default: FeatureRouteHandler } {
  if (typeof value !== 'object' || value === null || !('default' in value)) return false;
  return typeof value.default === 'function';
}

export async function loadFeatureHandlers(): Promise<readonly FeatureRouteHandler[]> {
  const directory = join(import.meta.dir, 'routes');
  if (!existsSync(directory)) return [];
  const names = readdirSync(directory)
    .filter((name) => name.endsWith('.ts'))
    .sort();
  const handlers: FeatureRouteHandler[] = [];
  for (const name of names) {
    const module: unknown = await import(pathToFileURL(join(directory, name)).href);
    if (!isFeatureModule(module)) {
      throw new ViewerServerError(`La ruta ${name} no exporta un manejador válido`);
    }
    handlers.push(module.default);
  }
  return handlers;
}

export async function dispatchFeature(context: {
  readonly request: Request;
  readonly url: URL;
  readonly documentId: string;
  readonly document: StoredViewerDocument;
  readonly engine: EnginePool;
  readonly handlers: readonly FeatureRouteHandler[];
}): Promise<Response | undefined> {
  if (context.handlers.length === 0) return undefined;
  const routeContext: FeatureRouteContext = {
    request: context.request,
    url: context.url,
    documentId: context.documentId,
    document: context.document,
    engine: context.engine,
  };
  for (const handler of context.handlers) {
    const response = await handler(routeContext);
    if (response !== undefined) return finalize(response, true);
  }
  return undefined;
}
