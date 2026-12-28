import type { CosDocument } from '../cos/document.ts';
import type { PdfDictionary, PdfObject, PdfStream } from '../cos/objects.ts';
import { asDictionary } from '../cos/page-attributes.ts';
import { PdfError } from '../cos/pdf-error.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { addProblem } from './problem-report.ts';

const MAX_EXPRESSION_DEPTH = 32;
const MAX_EXPRESSION_NODES = 1024;
const MEMBERSHIP_WORK = 64;
const DEFAULT_INTENT = 'View';
const EVERY_INTENT = 'All';

type Configuration = {
  readonly off: ReadonlySet<PdfDictionary>;
  readonly intents: ReadonlySet<string>;
  readonly considered: Map<PdfDictionary, boolean>;
};

export type OptionalContent = {
  configuration: Configuration | undefined;
};

export type OptionalContentContext = Pick<
  InterpreterContext,
  'document' | 'recorder' | 'optionalContent'
>;

type Term = boolean | 'ignored' | undefined;

export function createOptionalContent(): OptionalContent {
  return { configuration: undefined };
}

export function readPropertyList(
  document: CosDocument,
  resources: PdfDictionary | undefined,
  operand: PdfObject,
): PdfDictionary | undefined {
  if (operand === null || typeof operand !== 'object') return undefined;
  if (operand.kind === 'dictionary') return operand;
  if (operand.kind !== 'name') return undefined;
  const properties = lookup(document, resources, 'Properties');
  const entry = properties?.entries.get(operand.value);
  if (entry === undefined) {
    throw new PdfError(`No existen las propiedades /${operand.value} en los recursos`);
  }
  return asDictionary(document.resolve(entry));
}

export function isStreamVisible(context: InterpreterContext, stream: PdfStream): boolean {
  const entry = stream.dictionary.entries.get('OC');
  if (entry === undefined) return true;
  const content = asDictionary(context.document.resolve(entry));
  return content === undefined || isContentVisible(context, content);
}

export function isContentVisible(context: OptionalContentContext, content: PdfDictionary): boolean {
  const { document } = context;
  context.optionalContent.configuration ??= readConfiguration(context);
  const { configuration } = context.optionalContent;
  document.chargeWork(MEMBERSHIP_WORK);
  if (!isMembership(document, content)) {
    return !configuration.off.has(content) || !isConsidered(document, configuration, content);
  }
  const expression = content.entries.get('VE');
  if (expression !== undefined) {
    const budget = { nodes: MAX_EXPRESSION_NODES };
    const result = evaluate(document, configuration, expression, 0, budget);
    if (result !== undefined) return result !== false;
    addProblem(context.recorder, 'La expresión /VE de contenido opcional no es válida');
  }
  return evaluatePolicy(document, configuration, content);
}

function isConsidered(
  document: CosDocument,
  configuration: Configuration,
  group: PdfDictionary,
): boolean {
  const { intents, considered } = configuration;
  if (intents.has(EVERY_INTENT)) return true;
  let result = considered.get(group);
  if (result === undefined) {
    result = readIntents(document, group.entries.get('Intent')).some((name) => intents.has(name));
    considered.set(group, result);
  }
  return result;
}

function readIntents(document: CosDocument, entry: PdfObject | undefined): string[] {
  const value = entry === undefined ? null : document.resolve(entry);
  const single = nameOf(document, value);
  if (single !== undefined) return [single];
  if (value === null || typeof value !== 'object' || value.kind !== 'array') {
    return [DEFAULT_INTENT];
  }
  const names: string[] = [];
  for (const item of value.items) {
    document.chargeWork(MEMBERSHIP_WORK);
    const name = nameOf(document, item);
    if (name !== undefined) names.push(name);
  }
  return names;
}

function isMembership(document: CosDocument, content: PdfDictionary): boolean {
  if (nameOf(document, content.entries.get('Type')) === 'OCMD') return true;
  return content.entries.has('OCGs') || content.entries.has('VE');
}

function evaluate(
  document: CosDocument,
  configuration: Configuration,
  object: PdfObject,
  depth: number,
  budget: { nodes: number },
): Term {
  if (depth > MAX_EXPRESSION_DEPTH || budget.nodes <= 0) return undefined;
  budget.nodes -= 1;
  document.chargeWork(MEMBERSHIP_WORK);
  const value = document.resolve(object);
  if (value === null || typeof value !== 'object') return undefined;
  if (value.kind === 'dictionary') {
    if (!isConsidered(document, configuration, value)) return 'ignored';
    return !configuration.off.has(value);
  }
  if (value.kind !== 'array') return undefined;
  const [first, ...operands] = value.items;
  const operator = nameOf(document, first);
  if (operator !== 'And' && operator !== 'Or' && operator !== 'Not') return undefined;
  if (operands.length === 0 || (operator === 'Not' && operands.length !== 1)) return undefined;
  let result: Term = 'ignored';
  for (const operand of operands) {
    const item = evaluate(document, configuration, operand, depth + 1, budget);
    if (item === undefined) return undefined;
    if (item === 'ignored') continue;
    if (operator === 'Not') return !item;
    if (result === 'ignored') result = item;
    else result = operator === 'And' ? result && item : result || item;
  }
  return result;
}

function evaluatePolicy(
  document: CosDocument,
  configuration: Configuration,
  membership: PdfDictionary,
): boolean {
  const { off } = configuration;
  const groups = readGroups(document, membership.entries.get('OCGs')).filter((group) =>
    isConsidered(document, configuration, group),
  );
  if (groups.length === 0) return true;
  const isOn = (group: PdfDictionary) => !off.has(group);
  const isOff = (group: PdfDictionary) => off.has(group);
  switch (nameOf(document, membership.entries.get('P'))) {
    case 'AllOn':
      return groups.every(isOn);
    case 'AnyOff':
      return groups.some(isOff);
    case 'AllOff':
      return groups.every(isOff);
    default:
      return groups.some(isOn);
  }
}

function readGroups(document: CosDocument, entry: PdfObject | undefined): PdfDictionary[] {
  if (entry === undefined) return [];
  const value = document.resolve(entry);
  const single = asDictionary(value);
  if (single !== undefined) return [single];
  const groups: PdfDictionary[] = [];
  for (const item of itemsOf(document, value)) {
    document.chargeWork(MEMBERSHIP_WORK);
    const group = asDictionary(document.resolve(item));
    if (group !== undefined) groups.push(group);
  }
  return groups;
}

function readConfiguration(context: OptionalContentContext): Configuration {
  const off = new Set<PdfDictionary>();
  let intents: readonly string[] = [DEFAULT_INTENT];
  try {
    const { document } = context;
    const catalog = asDictionary(document.resolve(document.trailer.entries.get('Root') ?? null));
    const properties = lookup(document, catalog, 'OCProperties');
    const defaults = lookup(document, properties, 'D');
    if (defaults !== undefined) {
      intents = readIntents(document, defaults.entries.get('Intent'));
      addConfiguredGroups(document, properties, defaults, off);
    }
  } catch (error) {
    if (!(error instanceof PdfError)) throw error;
    addProblem(context.recorder, `No se pudo leer /OCProperties: ${error.message}`);
  }
  return { off, intents: new Set(intents), considered: new Map() };
}

function addConfiguredGroups(
  document: CosDocument,
  properties: PdfDictionary | undefined,
  configuration: PdfDictionary,
  off: Set<PdfDictionary>,
): void {
  if (nameOf(document, configuration.entries.get('BaseState')) === 'OFF') {
    for (const group of readGroups(document, properties?.entries.get('OCGs'))) off.add(group);
    for (const group of readGroups(document, configuration.entries.get('ON'))) off.delete(group);
  }
  for (const group of readGroups(document, configuration.entries.get('OFF'))) off.add(group);
  applyViewUsages(document, configuration.entries.get('AS'), off);
}

function applyViewUsages(
  document: CosDocument,
  usages: PdfObject | undefined,
  off: Set<PdfDictionary>,
): void {
  if (usages === undefined) return;
  const visited = new Set<PdfObject>();
  const viewCategories = new Map<PdfObject, boolean>();
  for (const item of itemsOf(document, document.resolve(usages))) {
    document.chargeWork(MEMBERSHIP_WORK);
    const application = asDictionary(document.resolve(item));
    if (application === undefined || visited.has(application)) continue;
    visited.add(application);
    if (nameOf(document, application.entries.get('Event')) !== 'View') continue;
    const categories = document.resolve(application.entries.get('Category') ?? null);
    let usesView = viewCategories.get(categories);
    if (usesView === undefined) {
      usesView = includesView(document, categories);
      viewCategories.set(categories, usesView);
    }
    if (!usesView) continue;
    const groups = document.resolve(application.entries.get('OCGs') ?? null);
    if (visited.has(groups)) continue;
    visited.add(groups);
    for (const group of readGroups(document, groups)) applyViewState(document, group, off);
  }
}

function includesView(document: CosDocument, categories: PdfObject): boolean {
  return itemsOf(document, categories).some((category) => {
    document.chargeWork(MEMBERSHIP_WORK);
    return nameOf(document, category) === 'View';
  });
}

function applyViewState(
  document: CosDocument,
  group: PdfDictionary,
  off: Set<PdfDictionary>,
): void {
  const view = lookup(document, lookup(document, group, 'Usage'), 'View');
  const state = nameOf(document, view?.entries.get('ViewState'));
  if (state === 'OFF') off.add(group);
  if (state === 'ON') off.delete(group);
}

function itemsOf(document: CosDocument, value: PdfObject): readonly PdfObject[] {
  const resolved = document.resolve(value);
  if (resolved === null || typeof resolved !== 'object' || resolved.kind !== 'array') return [];
  return resolved.items;
}

function lookup(
  document: CosDocument,
  dictionary: PdfDictionary | undefined,
  key: string,
): PdfDictionary | undefined {
  const entry = dictionary?.entries.get(key);
  return entry === undefined ? undefined : asDictionary(document.resolve(entry));
}

function nameOf(document: CosDocument, entry: PdfObject | undefined): string | undefined {
  if (entry === undefined) return undefined;
  const value = document.resolve(entry);
  if (value === null || typeof value !== 'object' || value.kind !== 'name') return undefined;
  return value.value;
}
