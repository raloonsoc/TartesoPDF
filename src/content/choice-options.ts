import type { CosDocument } from '../cos/document.ts';
import type { PdfObject } from '../cos/objects.ts';
import { arrayItems, ITEM_WORK } from './annotation-values.ts';
import { fieldTextValue } from './field-attributes.ts';

const MAX_OPTIONS = 10_000;

type Option = { readonly exportValue: string; readonly label: string };

type Positions = ReadonlyMap<string, readonly number[]>;

export type OptionList = {
  readonly items: readonly Option[];
  readonly byExport: Positions;
  readonly byLabel: Positions;
  readonly truncated: boolean;
};

export function readOptions(document: CosDocument, entries: readonly PdfObject[]): OptionList {
  const items = entries.slice(0, MAX_OPTIONS).map((item) => {
    document.chargeWork(ITEM_WORK);
    const pair = arrayItems(document, item);
    const exportValue = fieldTextValue(document, pair?.[0] ?? item) ?? '';
    const label = pair === undefined ? exportValue : fieldTextValue(document, pair[1] ?? null);
    return { exportValue, label: label ?? exportValue };
  });
  return {
    items,
    byExport: positionsBy(items, (option) => option.exportValue),
    byLabel: positionsBy(items, (option) => option.label),
    truncated: entries.length > MAX_OPTIONS,
  };
}

export function readValues(document: CosDocument, value: PdfObject): readonly string[] {
  const items = arrayItems(document, value) ?? [value];
  const values: string[] = [];
  for (const item of items.slice(0, MAX_OPTIONS)) {
    document.chargeWork(ITEM_WORK);
    const text = fieldTextValue(document, item);
    if (text !== undefined) values.push(text);
  }
  return values;
}

export function selectedOptions(
  options: OptionList,
  values: readonly string[],
  indices: readonly number[],
): readonly number[] {
  const pointed = [...new Set(indices)].filter((index) => options.items[index] !== undefined);
  if (pointed.length === values.length && describes(options, pointed, values)) return pointed;
  const taken = new Map<string, number>();
  const selected: number[] = [];
  for (const value of values) {
    const matches = options.byExport.get(value) ?? options.byLabel.get(value);
    const used = taken.get(value) ?? 0;
    const index = matches?.[used];
    if (index === undefined) continue;
    selected.push(index);
    taken.set(value, used + 1);
  }
  return selected;
}

function describes(
  options: OptionList,
  indices: readonly number[],
  values: readonly string[],
): boolean {
  const key = values.some((value) => options.byExport.has(value)) ? 'exportValue' : 'label';
  const pointed = indices.map((index) => options.items[index]?.[key] ?? '').sort();
  const expected = [...values].sort();
  return pointed.every((value, position) => value === expected[position]);
}

function positionsBy(items: readonly Option[], key: (option: Option) => string): Positions {
  const positions = new Map<string, number[]>();
  for (const [index, option] of items.entries()) {
    const known = positions.get(key(option));
    if (known === undefined) positions.set(key(option), [index]);
    else known.push(index);
  }
  return positions;
}
