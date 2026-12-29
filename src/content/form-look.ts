import type { GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { usesDirectCmyk } from './page-scope.ts';

const MAX_FORM_LOOKS = 64;

export type FormLook = {
  readonly graphics: GraphicsState;
  readonly directCmyk: boolean;
};

export function formLook(context: InterpreterContext, graphics: GraphicsState): number | undefined {
  if (
    context.colorLocked ||
    graphics.cell !== undefined ||
    graphics.fillPattern !== undefined ||
    graphics.strokePattern !== undefined
  ) {
    return undefined;
  }
  const { looks } = context.formState;
  const directCmyk = usesDirectCmyk(context.document);
  const known = looks.findIndex(
    (look) => look.directCmyk === directCmyk && inheritsTheSame(look.graphics, graphics),
  );
  if (known >= 0) return known;
  if (looks.length >= MAX_FORM_LOOKS) return undefined;
  looks.push({ graphics: { ...graphics }, directCmyk });
  return looks.length - 1;
}

function inheritsTheSame(known: GraphicsState, graphics: GraphicsState): boolean {
  const placement = { ctm: known.ctm, defaultMatrix: known.defaultMatrix };
  const values = new Map(Object.entries({ ...graphics, ...placement }));
  return Object.entries(known).every(([field, value]) => Object.is(values.get(field), value));
}
