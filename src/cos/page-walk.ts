import type { CosDocument } from './document.ts';
import { Int32List } from './int32-list.ts';
import { ObjectNumberSet } from './object-number-set.ts';
import type { PdfObject } from './objects.ts';
import { type PageNode, readPageNode } from './page-node.ts';
import { InheritanceContexts, NO_CONTEXT, NodeHandles } from './page-store.ts';
import { PdfError } from './pdf-error.ts';

const MAX_PAGE_TREE_NODES = 4_000_000;
const LEAVING = -1;
const LEAVING_DIRECT = -1;
const ROOT_KEY = 'root';

export const BROKEN_LEAF = -2;

export type PageLeaves = {
  readonly nodes: NodeHandles;
  readonly contexts: InheritanceContexts;
  readonly handles: Int32List;
  readonly inherited: Int32List;
};

export function walkPageTree(document: CosDocument, root: PdfObject): PageLeaves {
  const leaves: PageLeaves = {
    nodes: new NodeHandles(),
    contexts: new InheritanceContexts(),
    handles: new Int32List(),
    inherited: new Int32List(),
  };
  const { nodes, contexts } = leaves;
  const visited = new ObjectNumberSet();
  const keepsRepeated = (objectNumber: number): boolean => {
    if (visited.has(objectNumber)) return true;
    visited.add(objectNumber);
    return false;
  };
  const ancestors = new Ancestors();
  const pendingHandles = new Int32List();
  const pendingContexts = new Int32List();
  const push = (handle: number, context: number): void => {
    pendingHandles.push(handle);
    pendingContexts.push(context);
  };
  push(nodes.of(root, ROOT_KEY, 0), NO_CONTEXT);
  let nodeCount = 1;
  let cycle: PdfError | undefined;

  while (pendingHandles.length > 0) {
    document.checkOpenDeadline();
    const handle = pendingHandles.pop();
    const context = pendingContexts.pop();
    if (handle === undefined || context === undefined) break;
    if (context === LEAVING) {
      ancestors.leave(handle);
      continue;
    }
    const read = readPageNode(document, nodes.object(handle), keepsRepeated);
    if (read.kind !== 'branch') {
      leaves.handles.push(handle);
      leaves.inherited.push(read.kind === 'broken' ? BROKEN_LEAF : context);
      continue;
    }
    const key = read.objectNumber ?? nodes.directKey(handle);
    if (ancestors.has(key)) {
      cycle ??= cycleError(nodes.object(handle));
      continue;
    }
    push(ancestors.enter(key), LEAVING);
    nodeCount += read.kids.length;
    if (nodeCount > MAX_PAGE_TREE_NODES) {
      throw new PdfError('El árbol de páginas supera el máximo de nodos');
    }
    const childContext = contexts.extend(context, handle, read.dictionary);
    pushKids(read, key, nodes, (child) => push(child, childContext));
  }

  if (leaves.handles.length === 0 && cycle !== undefined) throw cycle;
  return leaves;
}

function pushKids(
  branch: Extract<PageNode, { kind: 'branch' }>,
  key: number | string,
  nodes: NodeHandles,
  push: (handle: number) => void,
): void {
  for (let index = branch.kids.length - 1; index >= 0; index -= 1) {
    const child = branch.kids[index];
    if (child !== undefined) push(nodes.of(child, branch.kidsNumber ?? `${key}k`, index));
  }
}

class Ancestors {
  private readonly numbers = new ObjectNumberSet();
  private readonly direct = new Set<string>();
  private readonly directPath: string[] = [];

  has(key: number | string): boolean {
    return typeof key === 'number' ? this.numbers.has(key) : this.direct.has(key);
  }

  enter(key: number | string): number {
    if (typeof key === 'number') {
      this.numbers.add(key);
      return key;
    }
    this.direct.add(key);
    this.directPath.push(key);
    return LEAVING_DIRECT;
  }

  leave(marker: number): void {
    if (marker !== LEAVING_DIRECT) {
      this.numbers.delete(marker);
      return;
    }
    const key = this.directPath.pop();
    if (key !== undefined) this.direct.delete(key);
  }
}

function cycleError(object: PdfObject): PdfError {
  if (object !== null && typeof object === 'object' && object.kind === 'reference') {
    return new PdfError(`El árbol de páginas repite el objeto ${object.objectNumber}`);
  }
  return new PdfError('El árbol de páginas repite un nodo');
}
