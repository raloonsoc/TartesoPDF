import { describe, expect, test } from 'bun:test';
import { DENSE_PERIMETER_EM } from '../src/content/substitute-outline.ts';
import { resolveCjkFallback } from '../src/fonts/cjk-fallback.ts';
import type { CidCollection } from '../src/fonts/cid-unicode.ts';
import { emboldenOutline } from '../src/fonts/embolden.ts';
import { type Outline, PathVerb } from '../src/fonts/outline.ts';

const DENSE = '龘龍龜鬱靐齉龖爨鑿鸞灩纛麤齾驫鱻朤鼺齼龗讟钃鸝虪囍響聲體國圖園';
const SAMPLE_STEP = 61;
const CURVE_STEPS = 16;
const STROKES = [0.045, 0.0225, -0.025];
const STYLES = ['sans', 'serif'] as const;
const BUDGETS = [DENSE_PERIMETER_EM, Number.POSITIVE_INFINITY];
const REGIONS: readonly CidCollection[] = ['Japan1', 'GB1', 'CNS1', 'Korea1'];

function sample(): string[] {
  const characters = [...DENSE];
  for (let codePoint = 0x4e00; codePoint <= 0x9fff; codePoint += SAMPLE_STEP) {
    characters.push(String.fromCodePoint(codePoint));
  }
  return characters;
}

function contourAreas({ verbs, points }: Outline): number[] {
  const areas: number[] = [];
  let index = 0;
  let x = 0;
  let y = 0;
  let startX = 0;
  let startY = 0;
  let area = 0;
  let open = false;
  const read = () => points[index++] ?? 0;
  const lineTo = (nextX: number, nextY: number) => {
    area += (x * nextY - nextX * y) / 2;
    x = nextX;
    y = nextY;
  };
  const finish = () => {
    if (!open) return;
    lineTo(startX, startY);
    areas.push(area);
    area = 0;
    open = false;
  };
  for (const verb of verbs) {
    if (verb === PathVerb.move) {
      finish();
      x = startX = read();
      y = startY = read();
      open = true;
    } else if (verb === PathVerb.line) {
      lineTo(read(), read());
    } else if (verb === PathVerb.cubic) {
      const [x0, y0] = [x, y];
      const [ax, ay, bx, by, cx, cy] = [read(), read(), read(), read(), read(), read()];
      for (let step = 1; step <= CURVE_STEPS; step++) {
        const t = step / CURVE_STEPS;
        const s = 1 - t;
        lineTo(
          s ** 3 * x0 + 3 * s * s * t * ax + 3 * s * t * t * bx + t ** 3 * cx,
          s ** 3 * y0 + 3 * s * s * t * ay + 3 * s * t * t * by + t ** 3 * cy,
        );
      }
    } else if (verb === PathVerb.close) {
      finish();
    }
  }
  finish();
  return areas;
}

describe('Engrosado de ideogramas densos', () => {
  for (const [style, region] of STYLES.flatMap((style) =>
    REGIONS.map((region) => [style, region] as const),
  )) {
    test(`ningún contorno de ${style} ${region} cambia de signo ni se anula`, () => {
      const font = resolveCjkFallback(region, { style, vertical: false, emboldening: 0 });
      const broken: string[] = [];
      let checked = 0;
      for (const character of sample()) {
        const found = font.glyphForUnicode(character);
        if (found === undefined) continue;
        const raw = found.font.outline(found.glyph);
        const outline = {
          verbs: raw.verbs,
          points: raw.points.map((value) => value / found.font.unitsPerEm),
        };
        const before = contourAreas(outline);
        for (const [stroke, budget] of STROKES.flatMap((stroke) =>
          BUDGETS.map((budget) => [stroke, budget] as const),
        )) {
          const after = contourAreas(emboldenOutline(outline, stroke, budget));
          for (const [index, area] of before.entries()) {
            checked++;
            if (area !== 0 && !((after[index] ?? 0) / area > 0.1)) {
              broken.push(`${character} ${stroke} contorno ${index}`);
            }
          }
        }
      }
      expect(checked).toBeGreaterThan(1000);
      expect(broken).toEqual([]);
    });
  }
});
