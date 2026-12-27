import { expect } from 'bun:test';
import { openDocument } from '../src/render/open-document.ts';
import type { Surface } from '../src/raster/surface.ts';
import { buildClassicPdf, type PdfFixture } from './pdf-builder.ts';

export type Field = readonly [value: number, bits: number];

export type Point = readonly [number, number];

const encoder = new TextEncoder();

export function packRecords(records: readonly (readonly Field[])[]): Uint8Array {
  const bytes: number[] = [];
  for (const record of records) {
    let text = '';
    for (const [value, bits] of record) text += value.toString(2).padStart(bits, '0');
    for (let start = 0; start < text.length; start += 8) {
      bytes.push(Number.parseInt(text.slice(start, start + 8).padEnd(8, '0'), 2));
    }
  }
  return Uint8Array.from(bytes);
}

export function bytesOf(values: readonly number[]): Field[] {
  return values.map((value) => [value, 8] as const);
}

export function vertex(flag: number, point: Point, color: readonly number[]): Field[] {
  return bytesOf([flag, point[0], point[1], ...color]);
}

export function patch(
  flag: number,
  points: readonly Point[],
  colors: readonly (readonly number[])[],
): Field[] {
  return bytesOf([flag, ...points.flat(), ...colors.flat()]);
}

export function rectangleBoundary(x: number, y: number, step: number): Point[] {
  const x1 = x + step;
  const x2 = x + 2 * step;
  const x3 = x + 3 * step;
  const y1 = y + step;
  const y2 = y + 2 * step;
  const y3 = y + 3 * step;
  return [
    [x, y],
    [x, y1],
    [x, y2],
    [x, y3],
    [x1, y3],
    [x2, y3],
    [x3, y3],
    [x3, y2],
    [x3, y1],
    [x3, y],
    [x2, y],
    [x1, y],
  ];
}

export function meshDictionary(type: number, overrides: Record<string, string> = {}): string {
  const entries: Record<string, string> = {
    ShadingType: String(type),
    ColorSpace: '/DeviceRGB',
    BitsPerCoordinate: '8',
    BitsPerComponent: '8',
    Decode: '[0 255 0 255 0 1 0 1 0 1]',
    ...(type === 5 ? { VerticesPerRow: '2' } : { BitsPerFlag: '8' }),
    ...overrides,
  };
  return Object.entries(entries)
    .map(([key, value]) => `/${key} ${value}`)
    .join(' ');
}

export type MeshPage = {
  readonly dictionary: string;
  readonly data: Uint8Array;
  readonly content?: string;
  readonly resources?: string;
  readonly objects?: readonly (readonly [number, PdfFixture])[];
};

export function renderMesh(page: MeshPage): {
  readonly surface: Surface;
  readonly problemCount: number;
  readonly problems: readonly string[];
} {
  const resources = page.resources ?? '<< /Shading << /Sh1 10 0 R >> >>';
  const objects = new Map<number, PdfFixture>([
    [1, '<< /Type /Catalog /Pages 2 0 R >>'],
    [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
    [3, `<< /Type /Page /MediaBox [0 0 100 100] /Resources ${resources} /Contents 4 0 R >>`],
    [4, { dictionary: '', data: encoder.encode(page.content ?? '/Sh1 sh') }],
    [10, { dictionary: page.dictionary, data: page.data }],
  ]);
  for (const [number, object] of page.objects ?? []) objects.set(number, object);
  return openDocument(buildClassicPdf(objects, '/Root 1 0 R')).renderPage(0, 100);
}

export type Rgb = readonly [number, number, number];

export const WHITE: Rgb = [255, 255, 255];
export const BLACK: Rgb = [0, 0, 0];
export const RED: Rgb = [255, 0, 0];
export const GREEN: Rgb = [0, 255, 0];
export const BLUE: Rgb = [0, 0, 255];
export const YELLOW: Rgb = [255, 255, 0];

export const A: Point = [10, 10];
export const B: Point = [90, 10];
export const C: Point = [10, 90];
export const D: Point = [90, 90];

export function bits(color: Rgb): number[] {
  return [color[0], color[1], color[2]];
}

export function expectRgb(
  surface: Surface,
  x: number,
  y: number,
  expected: Rgb,
  tolerance = 3,
): void {
  const offset = ((surface.height - 1 - Math.floor(y)) * surface.width + Math.floor(x)) * 4;
  const actual = [0, 1, 2].map((channel) => surface.pixels[offset + channel] ?? -1);
  for (const [channel, value] of actual.entries()) {
    expect(Math.abs(value - (expected[channel] ?? 0))).toBeLessThanOrEqual(tolerance);
  }
}
