import { ArithmeticDecoder } from './jbig2-arithmetic.ts';
import { joinBytes } from './jpx-bytes.ts';
import { JpxDataError } from './jpx-budget.ts';
import * as F from './jpx-contexts.ts';
import type { CodeBlock } from './jpx-geometry.ts';
import { RawBits } from './jpx-raw-bits.ts';

const BYPASS = 1;
const RESET = 2;
const VERTICALLY_CAUSAL = 8;
const SEGMENTATION_SYMBOLS = 32;
const FIRST_RAW_PASS = 10;
const SIGNIFICANCE_PASS = 0;
const REFINEMENT_PASS = 1;
const SEGMENTATION_MARK = 0xa;
const STRIPE = 4;
const BELOW =
  F.SIGNIFICANT_SOUTH | F.SIGNIFICANT_SOUTHWEST | F.SIGNIFICANT_SOUTHEAST | F.NEGATIVE_SOUTH;
const UNIFORM_STATE = 46;
const RUN_STATE = 3;
const ZERO_STATE = 4;
const MAX_FLAGS = 1026 * 6 + 2048;
const MAX_SAMPLES = 4096;

export class BlockDecoder {
  readonly magnitudes = new Int32Array(MAX_SAMPLES);
  readonly flags = new Int32Array(MAX_FLAGS);
  stride = 0;
  private width = 0;
  private height = 0;
  private zeroCoding: Uint8Array = new Uint8Array(256);
  private causal = false;
  private readonly contexts = new Uint8Array(F.CONTEXT_COUNT);
  private arithmetic: ArithmeticDecoder | undefined;
  private raw: RawBits | undefined;

  decode(block: CodeBlock, orientation: number, style: number, planes: number): void {
    this.width = (block.x1 - block.x0) | 0;
    this.height = (block.y1 - block.y0) | 0;
    this.stride = this.width + 2;
    this.magnitudes.fill(0, 0, this.width * this.height);
    this.flags.fill(0, 0, this.stride * (this.height + 2));
    this.zeroCoding = F.ZERO_CODING[orientation] ?? this.zeroCoding;
    this.causal = (style & VERTICALLY_CAUSAL) !== 0;
    this.resetContexts();
    const passes = Math.min(block.passes, 3 * planes - 2);
    let pass = 0;
    for (const segment of block.segments ?? []) {
      if (pass >= passes) break;
      const data = joinBytes(segment.chunks);
      const rawSegment = (style & BYPASS) !== 0 && isRawPass(pass);
      this.arithmetic = rawSegment ? undefined : new ArithmeticDecoder(data);
      this.raw = rawSegment ? new RawBits(data) : undefined;
      for (let count = 0; count < segment.passes && pass < passes; count++, pass++) {
        const plane = planes - 1 - Math.floor((pass + 2) / 3);
        const kind = (pass + 2) % 3;
        if (kind === SIGNIFICANCE_PASS) this.significancePass(plane);
        else if (kind === REFINEMENT_PASS) this.refinementPass(plane);
        else this.cleanupPass(plane, style, pass === passes - 1);
        if ((style & RESET) !== 0) this.resetContexts();
      }
    }
  }

  private resetContexts(): void {
    const { contexts } = this;
    contexts.fill(0);
    contexts[0] = ZERO_STATE << 1;
    contexts[F.RUN_CONTEXT] = RUN_STATE << 1;
    contexts[F.UNIFORM_CONTEXT] = UNIFORM_STATE << 1;
  }

  private significancePass(plane: number): void {
    const { width, height, stride, flags, zeroCoding, contexts, arithmetic, raw, causal } = this;
    for (let top = 0; top < height; top += STRIPE) {
      const bottom = Math.min(top + STRIPE, height);
      for (let x = 0; x < width; x++) {
        if (bottom - top === STRIPE && !this.hasNeighbors((top + 1) * stride + x + 1)) continue;
        for (let y = top; y < bottom; y++) {
          const index = (y + 1) * stride + x + 1;
          const state = flags[index] ?? 0;
          if ((state & F.SIGNIFICANT) !== 0) continue;
          const seen = causal && (y & 3) === 3 ? state & ~BELOW : state;
          if ((seen & F.NEIGHBORS) === 0) continue;
          const bit =
            arithmetic === undefined
              ? (raw?.read() ?? 0)
              : arithmetic.decode(contexts, zeroCoding[seen & F.NEIGHBORS] ?? 0);
          if (bit === 1) this.becomeSignificant(x, y, index, seen, plane);
          flags[index] = (flags[index] ?? 0) | F.VISITED;
        }
      }
    }
  }

  private refinementPass(plane: number): void {
    const { width, height, stride, flags, magnitudes, contexts, arithmetic, raw, causal } = this;
    const step = 1 << plane;
    for (let top = 0; top < height; top += STRIPE) {
      const bottom = Math.min(top + STRIPE, height);
      for (let x = 0; x < width; x++) {
        for (let y = top; y < bottom; y++) {
          const index = (y + 1) * stride + x + 1;
          const state = flags[index] ?? 0;
          if ((state & (F.SIGNIFICANT | F.VISITED)) !== F.SIGNIFICANT) continue;
          let bit: number;
          if (arithmetic === undefined) bit = raw?.read() ?? 0;
          else {
            const seen = causal && (y & 3) === 3 ? state & ~BELOW : state;
            const context =
              (state & F.REFINED) !== 0
                ? F.REFINEMENT_AGAIN
                : (seen & F.NEIGHBORS) !== 0
                  ? F.REFINEMENT_NEIGHBORS
                  : F.REFINEMENT_ALONE;
            bit = arithmetic.decode(contexts, context);
          }
          const offset = y * width + x;
          magnitudes[offset] = (magnitudes[offset] ?? 0) + (bit === 1 ? step : -step);
          flags[index] = state | F.REFINED;
        }
      }
    }
  }

  private cleanupPass(plane: number, style: number, last: boolean): void {
    const { width, height, stride, flags, zeroCoding, contexts, arithmetic, causal } = this;
    if (arithmetic === undefined) return;
    for (let top = 0; top < height; top += STRIPE) {
      const bottom = Math.min(top + STRIPE, height);
      for (let x = 0; x < width; x++) {
        let y = top;
        if (bottom - top === STRIPE && this.isQuietColumn(x, top)) {
          if (arithmetic.decode(contexts, F.RUN_CONTEXT) === 0) continue;
          const high = arithmetic.decode(contexts, F.UNIFORM_CONTEXT);
          y = top + 2 * high + arithmetic.decode(contexts, F.UNIFORM_CONTEXT);
          const index = (y + 1) * stride + x + 1;
          const state = flags[index] ?? 0;
          const seen = causal && (y & 3) === 3 ? state & ~BELOW : state;
          this.becomeSignificant(x, y, index, seen, plane);
          y += 1;
        }
        for (; y < bottom; y++) {
          const index = (y + 1) * stride + x + 1;
          const state = flags[index] ?? 0;
          if ((state & (F.SIGNIFICANT | F.VISITED)) === 0) {
            const seen = causal && (y & 3) === 3 ? state & ~BELOW : state;
            const context = zeroCoding[seen & F.NEIGHBORS] ?? 0;
            if (arithmetic.decode(contexts, context) === 1) {
              this.becomeSignificant(x, y, index, seen, plane);
            }
          }
          flags[index] = (flags[index] ?? 0) & ~F.VISITED;
        }
      }
    }
    if ((style & SEGMENTATION_SYMBOLS) !== 0) this.checkSegmentationSymbol(arithmetic, last);
  }

  private hasNeighbors(first: number): boolean {
    const { stride, flags } = this;
    const together =
      (flags[first] ?? 0) |
      (flags[first + stride] ?? 0) |
      (flags[first + 2 * stride] ?? 0) |
      (flags[first + 3 * stride] ?? 0);
    return (together & F.NEIGHBORS) !== 0;
  }

  private isQuietColumn(x: number, top: number): boolean {
    const { stride, flags } = this;
    const first = (top + 1) * stride + x + 1;
    const last = flags[first + 3 * stride] ?? 0;
    const together =
      (flags[first] ?? 0) |
      (flags[first + stride] ?? 0) |
      (flags[first + 2 * stride] ?? 0) |
      (this.causal ? last & ~BELOW : last);
    return (together & (F.SIGNIFICANT | F.VISITED | F.NEIGHBORS)) === 0;
  }

  private checkSegmentationSymbol(arithmetic: ArithmeticDecoder, last: boolean): void {
    let mark = 0;
    for (let bit = 0; bit < 4; bit++) {
      mark = mark * 2 + arithmetic.decode(this.contexts, F.UNIFORM_CONTEXT);
    }
    if (mark !== SEGMENTATION_MARK && !last) throw new JpxDataError('JPX: bloque de código dañado');
  }

  private becomeSignificant(
    x: number,
    y: number,
    index: number,
    state: number,
    plane: number,
  ): void {
    const { stride, flags, arithmetic } = this;
    let negative: number;
    if (arithmetic === undefined) negative = this.raw?.read() ?? 0;
    else {
      const key = (state & 0x0f) | ((state >> 4) & 0xf0);
      const entry = F.SIGN_CODING[key] ?? 0;
      const flip = entry >= F.SIGN_FLIP ? 1 : 0;
      negative = arithmetic.decode(this.contexts, entry & (F.SIGN_FLIP - 1)) ^ flip;
    }
    this.magnitudes[y * this.width + x] = 3 << plane;
    flags[index] = (flags[index] ?? 0) | F.SIGNIFICANT | (negative === 1 ? F.NEGATIVE : 0);
    const west = index - 1;
    const east = index + 1;
    const north = index - stride;
    const south = index + stride;
    flags[west] = (flags[west] ?? 0) | F.SIGNIFICANT_EAST | (negative === 1 ? F.NEGATIVE_EAST : 0);
    flags[east] = (flags[east] ?? 0) | F.SIGNIFICANT_WEST | (negative === 1 ? F.NEGATIVE_WEST : 0);
    flags[north] =
      (flags[north] ?? 0) | F.SIGNIFICANT_SOUTH | (negative === 1 ? F.NEGATIVE_SOUTH : 0);
    flags[south] =
      (flags[south] ?? 0) | F.SIGNIFICANT_NORTH | (negative === 1 ? F.NEGATIVE_NORTH : 0);
    flags[north - 1] = (flags[north - 1] ?? 0) | F.SIGNIFICANT_SOUTHEAST;
    flags[north + 1] = (flags[north + 1] ?? 0) | F.SIGNIFICANT_SOUTHWEST;
    flags[south - 1] = (flags[south - 1] ?? 0) | F.SIGNIFICANT_NORTHEAST;
    flags[south + 1] = (flags[south + 1] ?? 0) | F.SIGNIFICANT_NORTHWEST;
  }
}

function isRawPass(pass: number): boolean {
  return pass >= FIRST_RAW_PASS && (pass + 2) % 3 !== 2;
}
