import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { parseScore } from './real-causes.ts';
import { type DocumentModule, diagnoseScore } from './real-diagnose.ts';

function temporaryDirectory(): string {
  return mkdtempSync(join(tmpdir(), 'tartesopdf-real-diagnose-'));
}

describe('diagnoseScore', () => {
  test('no vuelve a dibujar cierre ni cuelgue y guarda un diagnóstico explícito', () => {
    const pdfs = temporaryDirectory();
    try {
      writeFileSync(join(pdfs, 'roto.pdf'), 'contenido');
      writeFileSync(join(pdfs, 'normal.pdf'), 'contenido');
      const calls: string[] = [];
      const module: DocumentModule = {
        openDocument() {
          calls.push('abrir');
          return {
            renderPage() {
              calls.push('dibujar');
              return { problemCount: 2, problems: ['uno', 'dos', 'uno'] };
            },
          };
        },
      };
      const score = parseScore(
        JSON.parse(
          '{"cierre":["cierre",""],"cuelgue":["cuelgue",""],"normal":["mal",""],"roto":["error",""],"__proto__":["cierre",""]}',
        ),
      );
      const diagnostics = diagnoseScore(score, pdfs, module);
      expect(calls).toEqual(['abrir', 'dibujar', 'abrir', 'dibujar']);
      expect(diagnostics.cierre?.[0]).toBe('cierre');
      expect(diagnostics.cierre?.[1]).toBe(1);
      expect(diagnostics.cierre?.[2]?.[0]).toMatch(/cierre/);
      expect(diagnostics.cierre?.[2]?.[0]).toMatch(/no se vuelve a dibujar/);
      expect(diagnostics.cuelgue?.[2]?.[0]).toMatch(/cuelgue/);
      expect(diagnostics.normal).toEqual(['mal', 2, ['uno', 'dos']]);
      expect(diagnostics.roto).toEqual(['error', 2, ['uno', 'dos']]);
      expect(Object.hasOwn(diagnostics, '__proto__')).toBe(true);
      expect(Object.getOwnPropertyDescriptor(diagnostics, '__proto__')?.value).toEqual([
        'cierre',
        1,
        ['La medición terminó en cierre; no se vuelve a dibujar'],
      ]);
      expect(JSON.stringify(diagnostics)).toContain('"__proto__"');
    } finally {
      rmSync(pdfs, { recursive: true, force: true });
    }
  });

  test('un fallo al abrir un PDF queda como diagnóstico explícito', () => {
    const pdfs = temporaryDirectory();
    try {
      writeFileSync(join(pdfs, 'malo.pdf'), 'contenido');
      const calls: string[] = [];
      const module: DocumentModule = {
        openDocument() {
          calls.push('abrir');
          throw new Error('no se pudo abrir');
        },
      };
      const score = parseScore({ malo: ['error', ''] });
      const diagnostics = diagnoseScore(score, pdfs, module);
      expect(calls).toEqual(['abrir']);
      expect(diagnostics.malo).toEqual(['error', 1, ['no se pudo abrir']]);
    } finally {
      rmSync(pdfs, { recursive: true, force: true });
    }
  });
});
