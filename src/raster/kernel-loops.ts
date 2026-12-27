import {
  block,
  br,
  brIf,
  i32,
  type Label,
  type Local,
  loop,
  type Node,
} from '../wasm/instructions.ts';
import { increment } from './kernel-state.ts';

export function whileTrue(
  condition: Node,
  body: (exit: Label, next: Label) => readonly Node[],
): Node {
  return block((exit) => [
    loop((again) => [brIf(exit, i32.eqz(condition)), block((next) => body(exit, next)), br(again)]),
  ]);
}

export function countUp(
  index: Local,
  from: Node,
  to: Node,
  body: (next: Label, exit: Label) => readonly Node[],
): Node {
  return block((done) => [
    index.set(from),
    loop((again) => [
      brIf(done, i32.geS(index.get, to)),
      block((next) => body(next, done)),
      increment(index),
      br(again),
    ]),
  ]);
}
