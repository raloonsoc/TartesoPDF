import type { PdfDictionary } from '../cos/objects.ts';
import type { SoftMaskHandle } from './draw-target.ts';
import type { GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { usesDirectCmyk } from './page-scope.ts';

type MaskOrigin = {
  readonly mask: PdfDictionary;
  readonly resources: PdfDictionary | undefined;
  readonly directCmyk: boolean;
  readonly graphics: GraphicsState;
};

const NOT_INHERITED = new Set<string>([
  'fillAlpha',
  'strokeAlpha',
  'blendMode',
  'softMask',
  'transfer',
  'transferBlocked',
  'cell',
] satisfies readonly (keyof GraphicsState)[]);

const origins = new WeakMap<SoftMaskHandle, MaskOrigin>();

export function rememberMask(
  handle: SoftMaskHandle,
  mask: PdfDictionary,
  { document, graphics, resources }: InterpreterContext,
): void {
  const directCmyk = usesDirectCmyk(document);
  origins.set(handle, { mask, resources, directCmyk, graphics: { ...graphics } });
}

export function isActiveMask(
  current: SoftMaskHandle | undefined,
  mask: PdfDictionary,
  { document, graphics, resources }: InterpreterContext,
): boolean {
  const origin = current === undefined ? undefined : origins.get(current);
  if (origin === undefined || origin.mask !== mask || origin.resources !== resources) return false;
  if (origin.directCmyk !== usesDirectCmyk(document)) return false;
  const inherited = new Map(Object.entries(origin.graphics));
  return Object.entries(graphics).every(
    ([field, value]) => NOT_INHERITED.has(field) || Object.is(inherited.get(field), value),
  );
}
