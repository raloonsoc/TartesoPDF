import type { PdfDictionary } from '../cos/objects.ts';
import type { DrawTarget } from './draw-target.ts';
import { createGraphicsStateStack, type GraphicsState } from './graphics-state.ts';
import type { InterpreterContext } from './interpreter-context.ts';
import { createMarkedContent } from './marked-content.ts';
import { createPathState } from './path-builder.ts';
import { endTextKnockout } from './text-knockout.ts';
import { createTextObjectState } from './text-state.ts';

export type NestedScope = {
  readonly graphics: GraphicsState;
  readonly resources: PdfDictionary | undefined;
  readonly target?: DrawTarget;
  readonly colorLocked?: boolean;
};

export function runNestedContent(
  context: InterpreterContext,
  scope: NestedScope,
  run: () => void,
): void {
  const parent = {
    target: context.target,
    graphics: context.graphics,
    stack: context.stack,
    path: context.path,
    textObject: context.textObject,
    resources: context.resources,
    marked: context.marked,
    bxDepth: context.bxDepth,
    colorLocked: context.colorLocked,
    lockedColorProblemReported: context.lockedColorProblemReported,
    retainsInlineImages: context.retainsInlineImages,
  };
  const target = scope.target ?? parent.target;
  const text = createTextObjectState();
  text.glyphCount = parent.textObject.glyphCount;
  text.glyphLimitReported = parent.textObject.glyphLimitReported;
  const stack = createGraphicsStateStack();
  const guardsClips = target.saveClip !== undefined && target.restoreClip !== undefined;
  if (guardsClips) target.saveClip?.();
  try {
    context.target = target;
    context.graphics = scope.graphics;
    context.stack = stack;
    context.path = createPathState(context.recorder);
    context.textObject = text;
    context.resources = scope.resources;
    context.marked = createMarkedContent();
    context.bxDepth = 0;
    context.colorLocked = scope.colorLocked ?? parent.colorLocked;
    context.retainsInlineImages = false;
    run();
  } finally {
    endTextKnockout(text, target);
    parent.textObject.glyphCount = text.glyphCount;
    parent.textObject.glyphLimitReported = text.glyphLimitReported;
    Object.assign(context, parent);
    if (guardsClips) {
      for (let index = 0; index <= stack.saved.length; index += 1) target.restoreClip?.();
    }
  }
}
