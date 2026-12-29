import type { GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';

const MAX_FORM_LOOKS = 64;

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
  const known = looks.findIndex((look) => inheritsTheSame(look, graphics));
  if (known >= 0) return known;
  if (looks.length >= MAX_FORM_LOOKS) return undefined;
  looks.push({ ...graphics });
  return looks.length - 1;
}

function inheritsTheSame(known: GraphicsState, graphics: GraphicsState): boolean {
  const placement = { ctm: known.ctm, defaultMatrix: known.defaultMatrix };
  const values = new Map(Object.entries({ ...graphics, ...placement }));
  return Object.entries(known).every(([field, value]) => Object.is(values.get(field), value));
}
