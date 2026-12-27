import { type Local, localAt, type Node } from './instructions.ts';

export type ValueType = 'i32' | 'f64' | 'v128';

export type FunctionImport = {
  readonly name: string;
  readonly params: readonly ValueType[];
  readonly results: readonly ValueType[];
};

export type FunctionDefinition = FunctionImport & {
  readonly locals: readonly ValueType[];
  readonly body: () => readonly Node[];
};

type Declarations = Readonly<Record<string, ValueType>>;
type Locals<Declared extends Declarations> = { readonly [Name in keyof Declared]: Local };

export function defineFunction<
  const Params extends Declarations,
  const Variables extends Declarations,
>(definition: {
  readonly name: string;
  readonly params: Params;
  readonly results: readonly ValueType[];
  readonly locals: Variables;
  readonly body: (variables: Locals<Params & Variables>) => readonly Node[];
}): FunctionDefinition {
  const params = Object.values(definition.params);
  const locals = Object.values(definition.locals);
  return {
    name: definition.name,
    params,
    results: definition.results,
    locals,
    body: () => {
      const names = [...Object.keys(definition.params), ...Object.keys(definition.locals)];
      const variables = Object.fromEntries(names.map((name, index) => [name, localAt(index)]));
      return definition.body(variables as Locals<Params & Variables>);
    },
  };
}
