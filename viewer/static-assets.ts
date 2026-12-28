import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { withHeaders } from './http.ts';

type BrandAsset = { readonly bytes: Uint8Array; readonly type: string };

export type StaticAssets = {
  serve(pathname: string): Response | undefined;
};

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ts': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

const BRAND_FILES: ReadonlyMap<string, string> = new Map([
  ['tokens.css', '../docs/brand/tokens.css'],
  ['logo.svg', '../docs/brand/logo.svg'],
  ['logo-dark.svg', '../docs/brand/logo-dark.svg'],
  ['symbol.svg', '../docs/brand/symbol.svg'],
  ['favicon.svg', '../docs/brand/favicon.svg'],
]);

const transpiler = new Bun.Transpiler({ loader: 'ts' });

function readAsset(relativePath: string): Uint8Array {
  return new Uint8Array(readFileSync(join(import.meta.dir, relativePath)));
}

function loadBrand(): ReadonlyMap<string, BrandAsset> {
  const brand = new Map<string, BrandAsset>();
  for (const [name, relativePath] of BRAND_FILES) {
    const bytes = readAsset(relativePath);
    brand.set(name, { bytes, type: MIME_TYPES[extname(name)] ?? 'application/octet-stream' });
  }
  return brand;
}

export function createStaticAssets(): StaticAssets {
  const index = readAsset('public/index.html');
  const style = readAsset('public/style.css');
  const brand = loadBrand();
  const transpiled = new Map<string, string>();

  function serveBrand(pathname: string): Response | undefined {
    const name = pathname.slice('/brand/'.length);
    const asset = brand.get(name);
    if (asset === undefined) return undefined;
    return withHeaders(asset.bytes, 200, {
      'Content-Type': asset.type,
      'Cache-Control': 'public, max-age=3600',
    });
  }

  function serveClientScript(pathname: string): Response | undefined {
    const name = pathname.slice('/app/'.length);
    if (!/^[a-z0-9-]+\.ts$/.test(name)) return undefined;
    const sourcePath = join(import.meta.dir, 'client', name);
    if (!existsSync(sourcePath)) return undefined;
    let code = transpiled.get(name);
    if (code === undefined) {
      code = transpiler.transformSync(readFileSync(sourcePath, 'utf8'));
      transpiled.set(name, code);
    }
    return withHeaders(code, 200, {
      'Content-Type': MIME_TYPES['.ts'] ?? 'text/javascript; charset=utf-8',
      'Cache-Control': 'no-store',
    });
  }

  return {
    serve(pathname: string): Response | undefined {
      if (pathname === '/' || pathname === '/index.html') {
        return withHeaders(index, 200, {
          'Content-Type': MIME_TYPES['.html'] ?? 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
      }
      if (pathname === '/style.css') {
        return withHeaders(style, 200, {
          'Content-Type': MIME_TYPES['.css'] ?? 'text/css; charset=utf-8',
          'Cache-Control': 'no-store',
        });
      }
      if (pathname.startsWith('/brand/')) return serveBrand(pathname);
      if (pathname.startsWith('/app/')) return serveClientScript(pathname);
      return undefined;
    },
  };
}

export function discoverFeatureScripts(): string {
  const directory = join(import.meta.dir, 'client');
  if (!existsSync(directory)) return '';
  return readdirSync(directory)
    .filter((name) => /^[a-z0-9-]+-feature\.ts$/.test(name))
    .sort()
    .map((name) => `<script type="module" src="/app/${name}"></script>`)
    .join('\n');
}
