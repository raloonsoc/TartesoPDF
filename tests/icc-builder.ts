import type { PdfFixture } from './pdf-builder.ts';

type Xyz = readonly [number, number, number];

export type CurveFixture =
  | { readonly kind: 'curv'; readonly values: readonly number[] }
  | { readonly kind: 'para'; readonly type: number; readonly parameters: readonly number[] };

export type ProfileFixture = {
  readonly version?: number;
  readonly space?: string;
  readonly pcs?: string;
  readonly signature?: string;
  readonly tags: readonly (readonly [string, Uint8Array])[];
};

export const ADOBE_PRIMARIES: readonly [Xyz, Xyz, Xyz] = [
  [0.60974, 0.31111, 0.01947],
  [0.20528, 0.62567, 0.06087],
  [0.14919, 0.06322, 0.74457],
];

export const SRGB_PRIMARIES: readonly [Xyz, Xyz, Xyz] = [
  [0.43607, 0.22249, 0.01392],
  [0.38515, 0.71687, 0.0971],
  [0.14307, 0.06061, 0.7141],
];

export const ADOBE_GAMMA: CurveFixture = { kind: 'curv', values: [563] };

export const SRGB_CURVE: CurveFixture = {
  kind: 'para',
  type: 3,
  parameters: [2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045],
};

const HEADER_BYTES = 128;
const FIXED_ONE = 65_536;

export function xyzTag([x, y, z]: Xyz): Uint8Array {
  const bytes = new Uint8Array(20);
  writeText(bytes, 0, 'XYZ ');
  const view = new DataView(bytes.buffer);
  for (const [index, value] of [x, y, z].entries()) {
    view.setInt32(8 + 4 * index, Math.round(value * FIXED_ONE));
  }
  return bytes;
}

export function curveTag(curve: CurveFixture): Uint8Array {
  if (curve.kind === 'curv') {
    const bytes = new Uint8Array(12 + 2 * curve.values.length);
    writeText(bytes, 0, 'curv');
    const view = new DataView(bytes.buffer);
    view.setUint32(8, curve.values.length);
    for (const [index, value] of curve.values.entries()) view.setUint16(12 + 2 * index, value);
    return bytes;
  }
  const bytes = new Uint8Array(12 + 4 * curve.parameters.length);
  writeText(bytes, 0, 'para');
  const view = new DataView(bytes.buffer);
  view.setUint16(8, curve.type);
  for (const [index, value] of curve.parameters.entries()) {
    view.setInt32(12 + 4 * index, Math.round(value * FIXED_ONE));
  }
  return bytes;
}

export function buildProfile(profile: ProfileFixture): Uint8Array {
  const tableBytes = 4 + 12 * profile.tags.length;
  let offset = HEADER_BYTES + tableBytes;
  const placed = profile.tags.map(([name, data]) => {
    const entry = { name, data, offset };
    offset += Math.ceil(data.length / 4) * 4;
    return entry;
  });
  const bytes = new Uint8Array(offset);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, offset);
  bytes[8] = profile.version ?? 2;
  writeText(bytes, 12, 'mntr');
  writeText(bytes, 16, profile.space ?? 'RGB ');
  writeText(bytes, 20, profile.pcs ?? 'XYZ ');
  writeText(bytes, 36, profile.signature ?? 'acsp');
  view.setUint32(HEADER_BYTES, placed.length);
  for (const [index, entry] of placed.entries()) {
    const at = HEADER_BYTES + 4 + 12 * index;
    writeText(bytes, at, entry.name);
    view.setUint32(at + 4, entry.offset);
    view.setUint32(at + 8, entry.data.length);
    bytes.set(entry.data, entry.offset);
  }
  return bytes;
}

export function matrixTags(
  primaries: readonly [Xyz, Xyz, Xyz],
  curve: CurveFixture,
): (readonly [string, Uint8Array])[] {
  const [red, green, blue] = primaries;
  return [
    ['rXYZ', xyzTag(red)],
    ['gXYZ', xyzTag(green)],
    ['bXYZ', xyzTag(blue)],
    ['rTRC', curveTag(curve)],
    ['gTRC', curveTag(curve)],
    ['bTRC', curveTag(curve)],
  ];
}

export function rgbProfile(
  primaries: readonly [Xyz, Xyz, Xyz] = ADOBE_PRIMARIES,
  curve: CurveFixture = ADOBE_GAMMA,
): Uint8Array {
  return buildProfile({ tags: matrixTags(primaries, curve) });
}

export function grayProfile(curve: CurveFixture, version = 2): Uint8Array {
  return buildProfile({ version, space: 'GRAY', tags: [['kTRC', curveTag(curve)]] });
}

export function profileStream(data: Uint8Array, components: number, extra = ''): PdfFixture {
  return { dictionary: `/N ${components} ${extra}`, data };
}

function writeText(bytes: Uint8Array, offset: number, text: string): void {
  for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index);
}
