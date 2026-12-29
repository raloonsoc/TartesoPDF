import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { type CoverageSink, rasterizeEdges } from '../src/raster/coverage.ts';
import type { Edges } from '../src/raster/edge-list.ts';
import { KERNEL_CODE } from '../src/raster/kernel-code.ts';
import { RasterError } from '../src/raster/raster-error.ts';
import { workLimit } from './work-limit.ts';

type Point = readonly [x: number, y: number];

const WIDTH = 16;
const HEIGHT = 12;
const SUBSAMPLES = 32;

let seed = 7;
function random(): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
}

function polygon(vertices: number): Point[] {
  return Array.from({ length: vertices }, () => [
    random() * (WIDTH + 6) - 3,
    random() * (HEIGHT + 6) - 3,
  ]);
}

function edgesOf(polygons: readonly Point[][]): Edges {
  const sides = polygons.flatMap((points) =>
    points.map((from, index) => [from, points[(index + 1) % points.length] ?? from] as const),
  );
  const slanted = sides.filter(([from, to]) => from[1] !== to[1]);
  return {
    x0: Float64Array.from(slanted, ([from, to]) => (from[1] < to[1] ? from[0] : to[0])),
    y0: Float64Array.from(slanted, ([from, to]) => Math.min(from[1], to[1])),
    x1: Float64Array.from(slanted, ([from, to]) => (from[1] < to[1] ? to[0] : from[0])),
    y1: Float64Array.from(slanted, ([from, to]) => Math.max(from[1], to[1])),
    direction: Int8Array.from(slanted, ([from, to]) => (from[1] < to[1] ? 1 : -1)),
    count: slanted.length,
  };
}

function coverageOf(edges: Edges, evenOdd: boolean): Float64Array {
  const coverage = new Float64Array(WIDTH * HEIGHT);
  const sink: CoverageSink = {
    writeRow(row, rowArea, rowCover, startColumn, endColumn) {
      let running = 0;
      for (let column = startColumn; column < endColumn; column++) {
        running += rowCover[column] ?? 0;
        const value = running + (rowArea[column] ?? 0);
        coverage[row * WIDTH + column] = Math.max(0, Math.min(1, value));
      }
    },
  };
  rasterizeEdges(edges, evenOdd, WIDTH, HEIGHT, sink);
  return coverage;
}

function sampledCoverage(polygons: readonly Point[][], evenOdd: boolean): Float64Array {
  const edges = edgesOf(polygons);
  const coverage = new Float64Array(WIDTH * HEIGHT);
  for (let line = 0; line < HEIGHT * SUBSAMPLES; line++) {
    const y = (line + 0.5) / SUBSAMPLES;
    const crossings: { x: number; direction: number }[] = [];
    for (let edge = 0; edge < edges.count; edge++) {
      const top = edges.y0[edge] ?? 0;
      const bottom = edges.y1[edge] ?? 0;
      if (y < top || y >= bottom) continue;
      const fromX = edges.x0[edge] ?? 0;
      const x = fromX + (((edges.x1[edge] ?? 0) - fromX) * (y - top)) / (bottom - top);
      crossings.push({ x, direction: edges.direction[edge] ?? 0 });
    }
    crossings.sort((first, second) => first.x - second.x);
    let next = 0;
    let winding = 0;
    for (let sample = 0; sample < WIDTH * SUBSAMPLES; sample++) {
      const x = (sample + 0.5) / SUBSAMPLES;
      while (next < crossings.length && (crossings[next]?.x ?? 0) <= x) {
        winding += evenOdd ? 1 : (crossings[next]?.direction ?? 0);
        next++;
      }
      if (evenOdd ? winding % 2 === 0 : winding === 0) continue;
      const index = Math.floor(line / SUBSAMPLES) * WIDTH + Math.floor(sample / SUBSAMPLES);
      coverage[index] = (coverage[index] ?? 0) + 1 / (SUBSAMPLES * SUBSAMPLES);
    }
  }
  return coverage;
}

function largestDifference(first: Float64Array, second: Float64Array): number {
  return first.reduce((worst, value, index) => {
    return Math.max(worst, Math.abs(value - (second[index] ?? 0)));
  }, 0);
}

test('la cobertura de figuras al azar coincide con la de un muestreo independiente', () => {
  for (let round = 0; round < 150; round++) {
    const polygons = [polygon(3 + (round % 5)), polygon(3)];
    for (const evenOdd of [false, true]) {
      const exact = coverageOf(edgesOf(polygons), evenOdd);
      const sampled = sampledCoverage(polygons, evenOdd);
      expect(largestDifference(exact, sampled)).toBeLessThan(0.07);
    }
  }
});

test('con más de 64 aristas en una fila la cobertura muestreada sigue a la referencia', () => {
  const polygons = Array.from({ length: 40 }, (_, index): Point[] => [
    [index * 0.4, -2],
    [index * 0.4 + 0.15 + random() * 0.1, -2],
    [index * 0.4 + random() * 0.3, HEIGHT + 2],
  ]);
  expect(edgesOf(polygons).count).toBeGreaterThan(64);
  for (const evenOdd of [false, true]) {
    const approximate = coverageOf(edgesOf(polygons), evenOdd);
    const sampled = sampledCoverage(polygons, evenOdd);
    expect(largestDifference(approximate, sampled)).toBeLessThan(0.15);
  }
});

test('una franja más fina que una muestra conserva su altura aunque se repita cientos de veces', () => {
  const strip = (top: number, bottom: number): Point[] => [
    [2, top],
    [14, top],
    [14, bottom],
    [2, bottom],
  ];
  for (const [top, bottom] of [
    [5.5, 5.52],
    [5.01, 5.03],
    [5.97, 6.01],
  ] as const) {
    const once = coverageOf(edgesOf([strip(top, bottom)]), false);
    const repeated = coverageOf(edgesOf(Array(300).fill(strip(top, bottom))), false);
    expect(largestDifference(once, repeated)).toBeLessThan(1e-9);
    const crowded = coverageOf(edgesOf(Array(1500).fill(strip(top, bottom))), false);
    expect(largestDifference(once, crowded)).toBeLessThan(1e-4);
  }
});

test('miles de agujas en la misma fila tapan lo mismo que una muestra a mano', () => {
  const needles = Array.from({ length: 2000 }, (): Point[] => {
    const top = random() * WIDTH;
    const bottom = random() * WIDTH;
    return [
      [top, -1],
      [top + 0.004, -1],
      [bottom, HEIGHT + 1],
    ];
  });
  const solid: Point[] = [
    [2, 2],
    [5, 2],
    [5, 9],
    [2, 9],
  ];
  const polygons = [...needles, solid];
  for (const evenOdd of [false, true]) {
    const dense = coverageOf(edgesOf(polygons), evenOdd);
    expect(largestDifference(dense, sampledCoverage(polygons, evenOdd))).toBeLessThan(0.2);
  }
  expect(coverageOf(edgesOf(polygons), false)[4 * WIDTH + 3]).toBeCloseTo(1, 5);
});

test('un relleno dentro de otro no altera las filas del de fuera', () => {
  const outer = edgesOf([polygon(5)]);
  const inner = edgesOf([polygon(7), polygon(4)]);
  const rows = (nested: boolean): number[] => {
    const seen: number[] = [];
    rasterizeEdges(outer, false, WIDTH, HEIGHT, {
      writeRow(_row, rowArea, rowCover, startColumn, endColumn) {
        if (nested) coverageOf(inner, false);
        seen.push(...rowArea.subarray(startColumn, endColumn));
        seen.push(...rowCover.subarray(startColumn, endColumn));
      },
    });
    return seen;
  };
  expect(rows(true)).toEqual(rows(false));
});

test('una figura estrecha dibujada tras otra ancha no arrastra restos de la primera', () => {
  const wide = edgesOf([polygon(9)]);
  const narrow: Point[] = [
    [6, 1],
    [7.5, 1],
    [7.5, 11],
    [6, 11],
  ];
  const alone = coverageOf(edgesOf([narrow]), false);
  coverageOf(wide, false);
  expect(coverageOf(edgesOf([narrow]), false)).toEqual(alone);
  coverageOf(edgesOf([narrow]), false);
  expect(largestDifference(alone, sampledCoverage([narrow], false))).toBeLessThan(0.07);
});

test('el cobro de trabajo corta un relleno a medias y el siguiente sale entero', () => {
  const edges = edgesOf([
    [
      [1, 1],
      [15, 1],
      [8, 11],
    ],
  ]);
  const expected = coverageOf(edges, false);
  let rows = 0;
  const sink: CoverageSink = {
    writeRow() {
      rows++;
    },
  };
  expect(() =>
    rasterizeEdges(edges, false, WIDTH, HEIGHT, sink, 0, HEIGHT, workLimit(120)),
  ).toThrow(RasterError);
  expect(rows).toBeGreaterThan(0);
  expect(rows).toBeLessThan(10);
  expect(coverageOf(edges, false)).toEqual(expected);
});

test('un relleno que no cabe en el tope de memoria se rechaza sin reservarla', () => {
  const points = polygon(3);
  const sink: CoverageSink = { writeRow() {} };
  expect(() => rasterizeEdges(edgesOf([points]), false, 2 ** 28, 4, sink)).toThrow(RasterError);
  expect(
    largestDifference(coverageOf(edgesOf([points]), false), sampledCoverage([points], false)),
  ).toBeLessThan(0.07);
});

test('el módulo generado es WebAssembly válido', () => {
  expect(WebAssembly.validate(Uint8Array.fromBase64(KERNEL_CODE))).toBe(true);
});

test('una superficie sin nada que rellenar no compila ningún módulo', async () => {
  const fill = resolve(import.meta.dir, '../src/raster/fill.ts');
  const surface = resolve(import.meta.dir, '../src/raster/surface.ts');
  const script = `
    let compiled = 0;
    const Original = WebAssembly.Module;
    WebAssembly.Module = new Proxy(Original, {
      construct(target, args) {
        compiled++;
        return Reflect.construct(target, args);
      },
    });
    const { fillPath } = await import(${JSON.stringify(fill)});
    const { createSurface } = await import(${JSON.stringify(surface)});
    const color = { red: 0, green: 0, blue: 0 };
    const surface = createSurface(8, 8, color);
    fillPath(surface, { verbs: new Uint8Array(0), points: new Float64Array(0) }, 'nonzero', color);
    const before = compiled;
    const points = Float64Array.of(1, 1, 7, 1, 7, 7);
    fillPath(surface, { verbs: Uint8Array.of(0, 1, 1, 4), points }, 'nonzero', color);
    process.stdout.write(before + ' ' + compiled);
  `;
  const child = Bun.spawn([process.execPath, '-e', script], { stdout: 'pipe', stderr: 'inherit' });
  expect(await new Response(child.stdout).text()).toBe('0 1');
});

function box(left: number, top: number, right: number, bottom: number): Point[] {
  return [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ];
}

function boxShare(left: number, top: number, right: number, bottom: number, cell: number): number {
  const x = cell % WIDTH;
  const y = Math.floor(cell / WIDTH);
  const across = Math.max(0, Math.min(right, x + 1) - Math.max(left, x));
  return across * Math.max(0, Math.min(bottom, y + 1) - Math.max(top, y));
}

test.each([false, true])(
  'los huecos separados de una misma figura no se tapan (par-impar: %p)',
  (evenOdd) => {
    const frame = [0.3, 0.4, 15.6, 11.7] as const;
    const holes = [0, 1, 2, 3, 4].map(
      (index) => [1.2 + index * 3, 1.3 + index, 2.7 + index * 3, 6.6 + index] as const,
    );
    const inner = holes.map(([left, top, right, bottom]) =>
      box(left, top, right, bottom).reverse(),
    );

    const coverage = coverageOf(edgesOf([box(...frame), ...inner]), evenOdd);

    for (const [cell, value] of coverage.entries()) {
      const expected = holes.reduce(
        (left, hole) => left - boxShare(...hole, cell),
        boxShare(...frame, cell),
      );
      expect(value).toBeCloseTo(expected, 9);
    }
  },
);

test('una fila con muchas figuras sueltas se mide sin muestrear', () => {
  const step = WIDTH / 60;
  const slivers = Array.from({ length: 60 }, (_, index): Point[] => [
    [index * step, 0.1],
    [index * step + step * 0.9, 0.35],
    [index * step + step * 0.2, 0.93],
  ]);

  const together = coverageOf(edgesOf(slivers), false);

  const apart = new Float64Array(WIDTH * HEIGHT);
  for (const sliver of slivers) {
    for (const [cell, value] of coverageOf(edgesOf([sliver]), false).entries()) {
      apart[cell] = (apart[cell] ?? 0) + value;
    }
  }
  expect(largestDifference(together, apart)).toBeLessThan(1e-9);
});

test.each([1, 16])(
  'una fila con miles de aristas y muchos cortes conserva la media cobertura (%d capas)',
  (layers) => {
    const box = (left: number, top: number, right: number, bottom: number): Point[] => [
      [left, top],
      [right, top],
      [right, bottom],
      [left, bottom],
    ];
    const bands = Array.from({ length: 1024 * layers }, (_, index) => {
      const left = 8 + (index % 128) / 64;
      const top = (Math.floor(index / 128) % 8) / 8 + 1 / 64;
      return box(left, top, left + 1 / 64, top + 1 / 16);
    });
    const extra = Array.from({ length: 20 }, (_, index) =>
      box(0, index / 64 + 0.001, 0.1, index / 64 + 0.003),
    );
    const coverage = coverageOf(edgesOf([...bands, ...extra]), false);
    expect(Math.abs((coverage[8] ?? 0) - 0.5)).toBeLessThan(0.05);
  },
);

test.each([
  ['casi regular', 2049, 4, (column: number) => 0.24 + (column % 5) * 0.002],
  ['muy fina', 500, 16, () => 0.3],
  ['de treinta bandas', 100, 30, () => 0.25],
  ['de veintiocho bandas', 300, 28, () => 0.25],
] as const)(
  'una trama %s de figuras sueltas conserva la media cobertura',
  (_, columns, bands, shift) => {
    const figures = Array.from({ length: columns * bands }, (_, index): Point[] => {
      const left = index % columns;
      const top = (Math.floor(index / columns) + shift(left)) / bands;
      const bottom = top + 0.5 / bands;
      return [
        [left, top],
        [left + 1, top],
        [left + 1, bottom],
        [left, bottom],
      ];
    });
    const row = new Float64Array(columns);
    const writeRow: CoverageSink['writeRow'] = (_, area, cover, first, end) => {
      let running = 0;
      for (let column = first; column < end; column++) {
        running += cover[column] ?? 0;
        row[column] = running + (area[column] ?? 0);
      }
    };
    rasterizeEdges(edgesOf(figures), false, columns, 1, { writeRow });
    const worst = row.reduce((largest, value) => Math.max(largest, Math.abs(value - 0.5)), 0);
    expect(worst).toBeLessThan(0.02);
  },
);

test('las filas que pasan por fuera también se cobran', () => {
  const chargedWith = (height: number): number => {
    const sides = Array.from({ length: 1000 }, (_, index): Point[] => [
      [0, 0],
      [2 * height, height],
      [2 * height + 1 + index, height],
    ]);
    let charged = 0;
    const charge = (units: number): void => {
      charged += units;
    };
    rasterizeEdges(edgesOf(sides), false, 1, height, { writeRow() {} }, 0, height, charge);
    return charged;
  };
  expect(chargedWith(4000)).toBeGreaterThan(chargedWith(10) * 20);
});
