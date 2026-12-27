import type { PdfObject } from '../cos/objects.ts';
import type { OptionList } from './choice-options.ts';

export type FieldCache = {
  readonly options: WeakMap<readonly PdfObject[], OptionList>;
  readonly kids: WeakMap<readonly PdfObject[], ReadonlyMap<PdfObject, number>>;
};

export function createFieldCache(): FieldCache {
  return { options: new WeakMap(), kids: new WeakMap() };
}
