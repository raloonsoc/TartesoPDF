use crate::chain;
use crate::circular::{self, Phase};
use crate::integer;
use crate::layout::{Instruction, MAX_LANES, Program, slice_at, slice_at_mut};
use crate::memo;
use crate::natural;
use crate::operation::Operation;
use core::arch::wasm32::*;
use core::slice;

const LANES_PER_VECTOR: usize = 2;
const VECTORS_PER_ROUND: usize = 8;
pub const LANES_PER_ROUND: usize = LANES_PER_VECTOR * VECTORS_PER_ROUND;
pub const LEFT_CONSTANT: u16 = 1;
pub const RIGHT_CONSTANT: u16 = 2;
pub const CHECKED: u16 = 4;

#[derive(Clone, Copy)]
struct Position {
    round: usize,
    offset: usize,
}

#[derive(Clone, Copy)]
struct Operand {
    address: *const v128,
    constant: bool,
}

impl Operand {
    fn step(&self) -> usize {
        usize::from(!self.constant)
    }

    #[inline(always)]
    fn first(&self) -> v128 {
        unsafe { v128_load(self.address) }
    }

    #[inline(always)]
    fn at(&self, position: Position) -> v128 {
        unsafe { v128_load(self.address.add(position.round).add(position.offset)) }
    }
}

pub struct Frame {
    target: *mut v128,
    left: Operand,
    right: Operand,
    vectors: usize,
    checked: bool,
}

fn operand(address: u32, constant: bool, lanes: usize) -> Operand {
    let used = if constant { LANES_PER_VECTOR } else { lanes };
    Operand {
        address: slice_at::<f64>(address, used).as_ptr().cast(),
        constant,
    }
}

impl Frame {
    pub fn new(instruction: &Instruction, lanes: usize) -> Self {
        let constants = instruction.constants;
        Self {
            target: slice_at_mut::<f64>(instruction.target, lanes)
                .as_mut_ptr()
                .cast(),
            left: operand(instruction.left, constants & LEFT_CONSTANT != 0, lanes),
            right: operand(instruction.right, constants & RIGHT_CONSTANT != 0, lanes),
            vectors: lanes / LANES_PER_VECTOR,
            checked: constants & CHECKED != 0,
        }
    }

    #[inline(always)]
    fn unary(&self, compute: impl Fn(v128) -> v128) {
        let left = self.left;
        if left.constant {
            let value = left.first();
            self.fill(|_| compute(value));
        } else {
            self.fill(|position| compute(left.at(position)));
        }
    }

    #[inline(always)]
    fn binary(&self, compute: impl Fn(v128, v128) -> v128) {
        if self.left.constant && !self.right.constant {
            let value = self.left.first();
            let right = self.right;
            self.fill(|position| compute(value, right.at(position)));
        } else {
            self.binary_from_column(compute);
        }
    }

    #[inline(always)]
    pub fn binary_from_column(&self, compute: impl Fn(v128, v128) -> v128) {
        let left = self.left;
        let right = self.right;
        if right.constant {
            let value = right.first();
            self.unary(|other| compute(other, value));
        } else {
            self.fill(|position| compute(left.at(position), right.at(position)));
        }
    }

    #[inline(always)]
    fn fill(&self, compute: impl Fn(Position) -> v128) {
        let mut round = 0;
        while round < self.vectors {
            let target = unsafe { self.target.add(round) };
            let place = |offset| unsafe {
                v128_store(target.add(offset), compute(Position { round, offset }));
            };
            place(0);
            place(1);
            place(2);
            place(3);
            place(4);
            place(5);
            place(6);
            place(7);
            round += VECTORS_PER_ROUND;
        }
    }

    #[inline(always)]
    fn arithmetic(&self, compute: impl Fn(v128, v128) -> v128) {
        if self.checked {
            self.binary(|left, right| finite(compute(left, right)));
        } else {
            self.binary(compute);
        }
    }

    #[inline(always)]
    fn compare(&self, compute: impl Fn(v128, v128) -> v128) {
        self.binary(|left, right| v128_and(compute(left, right), f64x2_splat(1.0)));
    }

    #[inline(always)]
    fn bits(&self, compute: impl Fn(v128, v128) -> v128) {
        self.binary(|left, right| {
            f64x2_convert_low_i32x4(compute(
                i32x4_trunc_sat_f64x2_zero(left),
                i32x4_trunc_sat_f64x2_zero(right),
            ))
        });
    }

    #[inline(always)]
    fn scalars(&self, compute: impl Fn(f64, f64) -> f64) {
        self.binary(|left, right| {
            f64x2(
                compute(
                    f64x2_extract_lane::<0>(left),
                    f64x2_extract_lane::<0>(right),
                ),
                compute(
                    f64x2_extract_lane::<1>(left),
                    f64x2_extract_lane::<1>(right),
                ),
            )
        });
    }

    #[inline(never)]
    fn circular(&self, operation: Operation, phase: Phase, lanes: usize) {
        let left = self.left;
        let used = if left.constant { 1 } else { self.vectors };
        if !circular::within_reach(unsafe { slice::from_raw_parts(left.address, used) }) {
            return self.remembered(operation, lanes);
        }
        for vector in 0..self.vectors {
            unsafe {
                let degrees = v128_load(left.address.add(vector * left.step()));
                v128_store(self.target.add(vector), circular::circular(degrees, phase));
            }
        }
    }

    fn remembered(&self, operation: Operation, lanes: usize) {
        memo::unary(
            operation,
            self.target.cast(),
            self.left.address.cast(),
            self.left.step(),
            lanes,
        );
    }

    fn select(&self, condition: Operand) {
        let chosen = |position: Position| f64x2_ne(condition.at(position), f64x2_splat(0.0));
        let left = self.left;
        let right = self.right;
        match (left.constant, right.constant) {
            (false, false) => self.fill(|position| {
                v128_bitselect(left.at(position), right.at(position), chosen(position))
            }),
            (false, true) => {
                let value = right.first();
                self.fill(|position| v128_bitselect(left.at(position), value, chosen(position)));
            }
            (true, false) => {
                let value = left.first();
                self.fill(|position| v128_bitselect(value, right.at(position), chosen(position)));
            }
            (true, true) => {
                let (taken, skipped) = (left.first(), right.first());
                self.fill(|position| v128_bitselect(taken, skipped, chosen(position)));
            }
        }
    }
}

fn finite(value: v128) -> v128 {
    let difference = f64x2_sub(value, value);
    v128_and(value, f64x2_eq(difference, f64x2_splat(0.0)))
}

fn unless_zero(divisor: v128, quotient: v128) -> v128 {
    v128_and(quotient, f64x2_ne(divisor, f64x2_splat(0.0)))
}

fn remainder(left: v128, right: v128) -> v128 {
    let dividend = integer::saturated(left);
    let divisor = integer::saturated(right);
    let whole = f64x2_trunc(f64x2_div(dividend, divisor));
    let rest = f64x2_sub(dividend, f64x2_mul(whole, divisor));
    let signed = v128_bitselect(dividend, rest, f64x2_splat(-0.0));
    unless_zero(divisor, signed)
}

fn quotient(left: v128, right: v128) -> v128 {
    let divisor = integer::saturated(right);
    let whole = f64x2_div(integer::saturated(left), divisor);
    unless_zero(divisor, integer::saturated(whole))
}

fn holds_in_all(condition: &[f64]) -> bool {
    condition.iter().all(|value| *value != 0.0)
}

fn holds_in_none(condition: &[f64]) -> bool {
    condition.iter().all(|value| *value == 0.0)
}

pub fn execute(program: &Program, lanes: usize) {
    assert!(lanes <= MAX_LANES && lanes.is_multiple_of(LANES_PER_ROUND));
    let instructions: &[Instruction] =
        slice_at(program.instructions, program.instruction_count as usize);
    let mut next = 0;
    while let Some(instruction) = instructions.get(next) {
        next += 1;
        let Some(operation) = Operation::from_code(instruction.operation) else {
            unreachable();
        };
        if operation == Operation::JumpIfNone || operation == Operation::JumpIfAll {
            let condition = slice_at(instruction.left, lanes);
            let jumps = if operation == Operation::JumpIfAll {
                holds_in_all(condition)
            } else {
                holds_in_none(condition)
            };
            if jumps {
                next = next.max(instruction.extra as usize);
            }
            continue;
        }
        let chained = instructions
            .get(next)
            .is_some_and(|following| chain::perform(operation, instruction, following, lanes));
        if chained {
            next += 1;
        } else {
            perform(operation, instruction, lanes);
        }
    }
}

fn perform(operation: Operation, instruction: &Instruction, lanes: usize) {
    let frame = Frame::new(instruction, lanes);
    match operation {
        Operation::JumpIfNone | Operation::JumpIfAll => {}
        Operation::Move => frame.unary(|value| value),
        Operation::Finite => frame.unary(finite),
        Operation::Select => frame.select(operand(instruction.extra, false, lanes)),
        Operation::Add => frame.arithmetic(|left, right| f64x2_add(left, right)),
        Operation::Sub => frame.arithmetic(|left, right| f64x2_sub(left, right)),
        Operation::Mul => frame.arithmetic(|left, right| f64x2_mul(left, right)),
        Operation::Div => {
            frame.arithmetic(|left, right| unless_zero(right, f64x2_div(left, right)))
        }
        Operation::Neg => frame.unary(|value| f64x2_neg(value)),
        Operation::Abs => frame.unary(|value| f64x2_abs(value)),
        Operation::Floor => frame.unary(|value| f64x2_floor(value)),
        Operation::Ceiling => frame.unary(|value| f64x2_ceil(value)),
        Operation::Truncate => frame.unary(|value| f64x2_trunc(value)),
        Operation::Round => frame.unary(|value| f64x2_floor(f64x2_add(value, f64x2_splat(0.5)))),
        Operation::Sqrt => frame.unary(|value| f64x2_sqrt(value)),
        Operation::ToInteger => frame.unary(integer::saturated),
        Operation::Idiv => frame.binary(quotient),
        Operation::Mod => frame.binary(remainder),
        Operation::And => frame.bits(|left, right| v128_and(left, right)),
        Operation::Or => frame.bits(|left, right| v128_or(left, right)),
        Operation::Xor => frame.bits(|left, right| v128_xor(left, right)),
        Operation::WideAnd => {
            frame.scalars(|left, right| f64::from(integer::wrap(left) & integer::wrap(right)))
        }
        Operation::WideOr => {
            frame.scalars(|left, right| f64::from(integer::wrap(left) | integer::wrap(right)))
        }
        Operation::WideXor => {
            frame.scalars(|left, right| f64::from(integer::wrap(left) ^ integer::wrap(right)))
        }
        Operation::NaturalAnd => frame.binary(natural::and),
        Operation::NaturalOr => frame.binary(natural::or),
        Operation::NaturalXor => frame.binary(natural::xor),
        Operation::NaturalMod => {
            let reciprocal = f64x2_splat(slice_at::<f64>(instruction.extra, 1)[0]);
            frame.binary(|left, right| natural::remainder(left, right, reciprocal));
        }
        Operation::Not => frame.scalars(|value, _| f64::from(!integer::wrap(value))),
        Operation::Negate => {
            frame.unary(|value| v128_and(f64x2_eq(value, f64x2_splat(0.0)), f64x2_splat(1.0)))
        }
        Operation::Shift => frame.scalars(integer::shift),
        Operation::Eq => frame.compare(|left, right| f64x2_eq(left, right)),
        Operation::Ne => frame.compare(|left, right| f64x2_ne(left, right)),
        Operation::Lt => frame.compare(|left, right| f64x2_lt(left, right)),
        Operation::Le => frame.compare(|left, right| f64x2_le(left, right)),
        Operation::Sin => frame.circular(operation, Phase::Sine, lanes),
        Operation::Cos => frame.circular(operation, Phase::Cosine, lanes),
        Operation::Ln | Operation::Log => frame.remembered(operation, lanes),
        Operation::Exp | Operation::Atan => memo::binary(
            operation,
            frame.target.cast(),
            (frame.left.address.cast(), frame.left.step()),
            (frame.right.address.cast(), frame.right.step()),
            lanes,
        ),
    }
}
