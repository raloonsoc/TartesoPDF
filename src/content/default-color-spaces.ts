import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary } from '../cos/objects.ts';
import {
  type ColorSpace,
  DEVICE_CMYK,
  DEVICE_GRAY,
  DEVICE_RGB,
  DIRECT_CMYK,
  initialColor,
} from './color-space.ts';
import { resolveColorSpace } from './color-space-parse.ts';
import type { GraphicsState } from './graphics-state.ts';
import { pageScope, usesDirectCmyk } from './page-scope.ts';

export type DeviceName = 'DeviceGray' | 'DeviceRGB' | 'DeviceCMYK';

const DEVICES: Readonly<Record<DeviceName, ColorSpace>> = {
  DeviceGray: DEVICE_GRAY,
  DeviceRGB: DEVICE_RGB,
  DeviceCMYK: DEVICE_CMYK,
};

type SelectedSpaces = Partial<Record<DeviceName, ColorSpace>>;

const caches = new WeakMap<object, WeakMap<PdfDictionary, SelectedSpaces>>();

export function selectedDeviceSpace(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  name: DeviceName,
): ColorSpace {
  const device = name === 'DeviceCMYK' && usesDirectCmyk(document) ? DIRECT_CMYK : DEVICES[name];
  if (resources === undefined) return device;
  const scope = pageScope(document);
  let cache = caches.get(scope);
  if (cache === undefined) {
    cache = new WeakMap();
    caches.set(scope, cache);
  }
  let spaces = cache.get(resources);
  if (spaces === undefined) {
    spaces = {};
    cache.set(resources, spaces);
  }
  let space = spaces[name];
  if (space === undefined) {
    const resolution = resolveColorSpace(document, resources, { kind: 'name', value: name });
    space = resolution.kind === 'supported' ? resolution.space : device;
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
