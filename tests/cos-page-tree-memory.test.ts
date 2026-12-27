import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runEngine } from './engine-run.ts';
import { buildMillionPagePdf, MILLION_PAGES } from './million-page-pdf.ts';

const MAX_MILLION_PAGE_RESIDENT_BYTES = 1024 * 1024 * 1024;
const MAX_SECONDS = 60;

test('abre por la última página un millón de páginas con /Count falsos en la memoria fijada', () => {
  const directory = mkdtempSync(join(tmpdir(), 'tartesopdf-pages-'));
  try {
    const run = runEngine({
      directory,
      name: 'millon',
      bytes: buildMillionPagePdf(),
      longSide: 100,
      page: MILLION_PAGES,
      maxSeconds: MAX_SECONDS,
    });

    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(`"paginas":${MILLION_PAGES}`);
    expect(run.stdout).toContain('"pt":[200,100]');
    expect(run.residentBytes).toBeLessThan(MAX_MILLION_PAGE_RESIDENT_BYTES);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 90_000);
