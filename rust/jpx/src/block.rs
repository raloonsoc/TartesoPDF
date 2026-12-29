use crate::arithmetic::Arithmetic;
use crate::contexts::{self as flag, NEGATIVE, NEIGHBORS, REFINED, SIGNIFICANT, VISITED};
use crate::raw::RawBits;
use core::ops::Neg;

const MAX_SAMPLES: usize = 4096;
const MAX_FLAGS: usize = 1026 * 6 + 2048;
const BYPASS: u32 = 1;
const RESET: u32 = 2;
const VERTICALLY_CAUSAL: u32 = 8;
const SEGMENTATION_SYMBOLS: u32 = 32;
const FIRST_RAW_PASS: u32 = 10;
const SEGMENTATION_MARK: u32 = 0xa;
const STRIPE: usize = 4;
const UNIFORM_STATE: u8 = 46 << 1;
const RUN_STATE: u8 = 3 << 1;
const ZERO_STATE: u8 = 4 << 1;

pub struct Block {
    width: usize,
    height: usize,
    stride: usize,
    orientation: usize,
    style: u32,
    planes: u32,
    pass: u32,
    passes: u32,
    contexts: [u8; flag::COUNT],
    magnitudes: [i32; MAX_SAMPLES],
    flags: [u16; MAX_FLAGS],
}

pub struct Placement {
    pub start: usize,
    pub step: usize,
    pub row_step: usize,
    pub shift: u32,
}

impl Block {
    pub fn begin(
        &mut self,
        width: usize,
        height: usize,
        orientation: usize,
        style: u32,
        planes: u32,
        passes: u32,
    ) {
        self.width = width;
        self.height = height;
        self.stride = width + 2;
        self.orientation = orientation;
        self.style = style;
        self.planes = planes;
        self.pass = 0;
        self.passes = passes.min(3 * planes - 2);
        self.magnitudes[..width * height].fill(0);
        self.flags[..self.stride * (height + 2)].fill(0);
        self.reset_contexts();
    }

    pub fn decode(&mut self, data: &[u8], passes: u32) -> bool {
        if self.style & BYPASS != 0 && is_raw(self.pass) {
            self.decode_passes(&mut RawBits::new(data), passes)
        } else {
            self.decode_passes(&mut Arithmetic::new(data), passes)
        }
    }

    fn decode_passes(&mut self, bits: &mut impl BitReader, passes: u32) -> bool {
        let end = self.passes.min(self.pass.saturating_add(passes));
        while self.pass < end {
            let plane = self.planes - 1 - self.pass.div_ceil(3);
            match (self.pass + 2) % 3 {
                0 => self.significance_pass(bits, plane),
                1 => self.refinement_pass(bits, plane),
                _ => {
                    if !self.cleanup_pass(bits, plane) {
                        return false;
                    }
                }
            }
            if self.style & RESET != 0 {
                self.reset_contexts();
            }
            self.pass += 1;
        }
        true
    }

    pub fn place<T: Copy + Neg<Output = T>>(
        &self,
        samples: &mut [T],
        placement: &Placement,
        convert: impl Fn(u32) -> T,
    ) {
        let &Placement {
            start,
            step,
            row_step,
            shift,
        } = placement;
        for row in 0..self.height {
            let magnitudes = &self.magnitudes[row * self.width..][..self.width];
            let flags = &self.flags[(row + 1) * self.stride + 1..][..self.width];
            let target = &mut samples[start + row * row_step..][..(self.width - 1) * step + 1];
            let cells = target.iter_mut().step_by(step);
            for ((cell, &magnitude), &state) in cells.zip(magnitudes).zip(flags) {
                let mut magnitude = magnitude as u32;
                if magnitude == 0 {
                    continue;
                }
                if shift > 0 && magnitude.checked_shr(shift + 1).unwrap_or(0) != 0 {
                    magnitude >>= shift;
                }
                let value = convert(magnitude);
                *cell = if state & NEGATIVE != 0 { -value } else { value };
            }
        }
    }

    fn reset_contexts(&mut self) {
        self.contexts = [0; flag::COUNT];
        self.contexts[0] = ZERO_STATE;
        self.contexts[flag::RUN] = RUN_STATE;
        self.contexts[flag::UNIFORM] = UNIFORM_STATE;
    }

    fn seen(&self, state: u16, y: usize) -> u16 {
        if self.style & VERTICALLY_CAUSAL != 0 && y % STRIPE == STRIPE - 1 {
            state & !flag::BELOW
        } else {
            state
        }
    }

    fn column_flags(&self, first: usize) -> [u16; STRIPE] {
        let stride = self.stride;
        [
            self.flags[first],
            self.flags[first + stride],
            self.flags[first + 2 * stride],
            self.flags[first + 3 * stride],
        ]
    }

    fn significance_pass(&mut self, bits: &mut impl BitReader, plane: u32) {
        let zero_coding = flag::zero_coding_of(self.orientation);
        for top in (0..self.height).step_by(STRIPE) {
            let bottom = (top + STRIPE).min(self.height);
            for x in 0..self.width {
                let first = (top + 1) * self.stride + x + 1;
                if bottom - top == STRIPE {
                    let [one, two, three, four] = self.column_flags(first);
                    if (one | two | three | four) & NEIGHBORS == 0 {
                        continue;
                    }
                }
                for y in top..bottom {
                    let index = first + (y - top) * self.stride;
                    let state = self.flags[index];
                    let seen = self.seen(state, y);
                    if state & SIGNIFICANT != 0 || seen & NEIGHBORS == 0 {
                        continue;
                    }
                    let context = zero_coding[usize::from(seen & NEIGHBORS)];
                    if bits.read(&mut self.contexts[usize::from(context)]) == 1 {
                        self.become_significant(bits, x, y, seen, plane);
                    }
                    self.flags[index] |= VISITED;
                }
            }
        }
    }

    fn refinement_pass(&mut self, bits: &mut impl BitReader, plane: u32) {
        let step = 1i32 << plane;
        for top in (0..self.height).step_by(STRIPE) {
            let bottom = (top + STRIPE).min(self.height);
            for x in 0..self.width {
                for y in top..bottom {
                    let index = (y + 1) * self.stride + x + 1;
                    let state = self.flags[index];
                    if state & (SIGNIFICANT | VISITED) != SIGNIFICANT {
                        continue;
                    }
                    let context = if state & REFINED != 0 {
                        flag::REFINEMENT_AGAIN
                    } else if self.seen(state, y) & NEIGHBORS != 0 {
                        flag::REFINEMENT_NEIGHBORS
                    } else {
                        flag::REFINEMENT_ALONE
                    };
                    let bit = bits.read(&mut self.contexts[context]);
                    self.magnitudes[y * self.width + x] += if bit == 1 { step } else { -step };
                    self.flags[index] = state | REFINED;
                }
            }
        }
    }

    fn cleanup_pass<B: BitReader>(&mut self, decoder: &mut B, plane: u32) -> bool {
        if !B::CODED {
            return true;
        }
        let zero_coding = flag::zero_coding_of(self.orientation);
        for top in (0..self.height).step_by(STRIPE) {
            let bottom = (top + STRIPE).min(self.height);
            for x in 0..self.width {
                let mut y = top;
                if bottom - top == STRIPE && self.is_quiet(x, top) {
                    if decoder.read(&mut self.contexts[flag::RUN]) == 0 {
                        continue;
                    }
                    let uniform = &mut self.contexts[flag::UNIFORM];
                    let run = 2 * decoder.read(uniform) + decoder.read(uniform);
                    y += run as usize;
                    let seen = self.seen(self.flags[(y + 1) * self.stride + x + 1], y);
                    self.become_significant(decoder, x, y, seen, plane);
                    y += 1;
                }
                while y < bottom {
                    let index = (y + 1) * self.stride + x + 1;
                    let state = self.flags[index];
                    if state & (SIGNIFICANT | VISITED) == 0 {
                        let seen = self.seen(state, y);
                        let context = zero_coding[usize::from(seen & NEIGHBORS)];
                        if decoder.read(&mut self.contexts[usize::from(context)]) == 1 {
                            self.become_significant(decoder, x, y, seen, plane);
                        }
                    }
                    self.flags[index] &= !VISITED;
                    y += 1;
                }
            }
        }
        self.style & SEGMENTATION_SYMBOLS == 0 || self.ends_with_mark(decoder)
    }

    fn is_quiet(&self, x: usize, top: usize) -> bool {
        let [one, two, three, four] = self.column_flags((top + 1) * self.stride + x + 1);
        let together = one | two | three | self.seen(four, top + STRIPE - 1);
        together & (SIGNIFICANT | VISITED | NEIGHBORS) == 0
    }

    fn ends_with_mark(&mut self, decoder: &mut impl BitReader) -> bool {
        let uniform = &mut self.contexts[flag::UNIFORM];
        let mark = (0..4).fold(0, |mark, _| 2 * mark + decoder.read(uniform));
        mark == SEGMENTATION_MARK || self.pass + 1 == self.passes
    }

    #[inline(always)]
    fn become_significant(
        &mut self,
        bits: &mut impl BitReader,
        x: usize,
        y: usize,
        seen: u16,
        plane: u32,
    ) {
        let index = (y + 1) * self.stride + x + 1;
        let negative = bits.read_sign(&mut self.contexts, seen);
        self.magnitudes[y * self.width + x] = 3 << plane;
        let mark = |significant: u16, sign: u16| significant | if negative { sign } else { 0 };
        let flags = &mut self.flags;
        let (north, south) = (index - self.stride, index + self.stride);
        flags[index] |= mark(SIGNIFICANT, NEGATIVE);
        flags[index - 1] |= mark(flag::SIGNIFICANT_EAST, flag::NEGATIVE_EAST);
        flags[index + 1] |= mark(flag::SIGNIFICANT_WEST, flag::NEGATIVE_WEST);
        flags[north] |= mark(flag::SIGNIFICANT_SOUTH, flag::NEGATIVE_SOUTH);
        flags[south] |= mark(flag::SIGNIFICANT_NORTH, flag::NEGATIVE_NORTH);
        flags[north - 1] |= flag::SIGNIFICANT_SOUTHEAST;
        flags[north + 1] |= flag::SIGNIFICANT_SOUTHWEST;
        flags[south - 1] |= flag::SIGNIFICANT_NORTHEAST;
        flags[south + 1] |= flag::SIGNIFICANT_NORTHWEST;
    }
}

trait BitReader {
    const CODED: bool;
    fn read(&mut self, context: &mut u8) -> u32;
    fn read_sign(&mut self, contexts: &mut [u8; flag::COUNT], seen: u16) -> bool;
}

impl BitReader for Arithmetic<'_> {
    const CODED: bool = true;

    #[inline(always)]
    fn read(&mut self, context: &mut u8) -> u32 {
        self.decode(context)
    }

    #[inline(always)]
    fn read_sign(&mut self, contexts: &mut [u8; flag::COUNT], seen: u16) -> bool {
        let (context, flip) = flag::sign_context(seen);
        self.decode(&mut contexts[context]) ^ flip == 1
    }
}

impl BitReader for RawBits<'_> {
    const CODED: bool = false;

    fn read(&mut self, _: &mut u8) -> u32 {
        self.next()
    }

    fn read_sign(&mut self, _: &mut [u8; flag::COUNT], _: u16) -> bool {
        self.next() == 1
    }
}

fn is_raw(pass: u32) -> bool {
    pass >= FIRST_RAW_PASS && (pass + 2) % 3 != 2
}
