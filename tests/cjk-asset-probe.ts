import { spyOn } from 'bun:test';
import * as assets from '../src/fonts/fallback-assets.ts';
import { openDocument } from '../src/render/open-document.ts';

const RENDER_WIDTH = 100;

const spy = spyOn(assets, 'readFallbackAsset');
openDocument(await Bun.stdin.bytes()).renderPage(0, RENDER_WIDTH);
process.stdout.write(JSON.stringify(spy.mock.calls.map(([id]) => id)));
