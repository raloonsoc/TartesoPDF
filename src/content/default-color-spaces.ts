import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import {
  type ColorSpace,
  DEVICE_CMYK,
  DEVICE_GRAY,
  DEVICE_RGB,
  initialColor,
} from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { GraphicsState } from './graphics-state.ts';

export type DeviceName = 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK';

const DEVICES: Readonly<Record<DeviceName, ColorSpace>> = {
  DeviceGray: DEVICE_GRAY,
  DeviceRGB: DEVICE_RGB,
  DeviceCMYK: DEVICE_CMYK,
};

const cache = new WeakMap<PdfDictionary, Partial<Record<DeviceName, ColorSpace>>>();

export function selectedDeviceSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: DeviceName,
): ColorSpace {
  if (resources === undefined) return DEVICES[name];
  let spaces = cache.get(resources);
  if (spaces === undefined) {
    spaces = {};
    cache.set(resources, spaces);
  }
  let space = spaces[name];
  if (space === undefined) {
    const resolution = resolveColorSpace(document, resources, { kind: 'name', value: name });
    space = resolution.kind === 'supported' ? resolution.space : DEVICES[name];
    spaces[name] = space;
  }
  return space;
}

export function applyInitialColorSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  graphics: GraphicsState,
): void {
  const space = selectedDeviceSpace(document, resources, 'DeviceGray');
  if (space === DEVICE_GRAY) return;
  const color = initialColor(space);
  graphics.fillSpace = space;
  graphics.strokeSpace = space;
  graphics.fillColor = color;
  graphics.strokeColor = color;
}
