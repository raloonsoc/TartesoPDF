import { Int32List } from './int32-list.ts';
import type { PdfDictionary, PdfObject } from './objects.ts';
import { type InheritableAttributes, NO_ATTRIBUTES } from './page-attributes.ts';
import { MAX_OBJECT_NUMBER } from './xref-section.ts';

export const NO_CONTEXT = 0;

const INHERITABLE_NAMES = ['Resources', 'MediaBox', 'CropBox', 'Rotate'] as const;
const SLOTS_PER_CONTEXT = 1 + INHERITABLE_NAMES.length;

export class NodeHandles {
  private readonly others: { readonly object: PdfObject; readonly key: string }[] = [];
  private readonly handles = new Map<string, number>();

  of(object: PdfObject, source: number | string, index: number): number {
    const reference =
      object !== null && typeof object === 'object' && object.kind === 'reference'
        ? object
        : undefined;
    if (
      reference !== undefined &&
      reference.generation === 0 &&
      reference.objectNumber >= 0 &&
      reference.objectNumber <= MAX_OBJECT_NUMBER
    ) {
      return reference.objectNumber;
    }
    const key =
      reference === undefined
        ? `${source}/${index}`
        : `${reference.objectNumber} ${reference.generation} R`;
    const known = this.handles.get(key);
    if (known !== undefined) return known;
    this.others.push({ object, key });
    const handle = -this.others.length;
    this.handles.set(key, handle);
    return handle;
  }

  object(handle: number): PdfObject {
    if (handle >= 0) return { kind: 'reference', objectNumber: handle, generation: 0 };
    return this.others[-handle - 1]?.object ?? null;
  }

  directKey(handle: number): string {
    return this.others[-handle - 1]?.key ?? String(handle);
  }
}

export class InheritanceContexts {
  private readonly slots = new Int32List();

  constructor() {
    for (let slot = 0; slot < SLOTS_PER_CONTEXT; slot += 1) this.slots.push(NO_CONTEXT);
  }

  extend(parent: number, handle: number, dictionary: PdfDictionary): number {
    const declares = INHERITABLE_NAMES.map(
      (name) => (dictionary.entries.get(name) ?? null) !== null,
    );
    if (!declares.includes(true)) return parent;
    const context = this.slots.length / SLOTS_PER_CONTEXT;
    this.slots.push(handle);
    for (const [index, declared] of declares.entries()) {
      this.slots.push(declared ? context : this.source(parent, index));
    }
    return context;
  }

  attributes(
    context: number,
    read: (handle: number) => PdfDictionary | undefined,
  ): InheritableAttributes {
    if (context === NO_CONTEXT) return NO_ATTRIBUTES;
    const [resources, mediaBox, cropBox, rotate] = INHERITABLE_NAMES.map((name, index) => {
      const source = this.source(context, index);
      if (source === NO_CONTEXT) return undefined;
      const handle = this.slots.at(source * SLOTS_PER_CONTEXT) ?? NO_CONTEXT;
      return read(handle)?.entries.get(name);
    });
    return { resources, mediaBox, cropBox, rotate };
  }

  private source(context: number, index: number): number {
    return this.slots.at(context * SLOTS_PER_CONTEXT + 1 + index) ?? NO_CONTEXT;
  }
}
