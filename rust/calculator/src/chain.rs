use crate::layout::{Instruction, slice_at};
use crate::machine::{CHECKED, Frame, LEFT_CONSTANT, RIGHT_CONSTANT};
use crate::natural;
use crate::operation::Operation;
use core::arch::wasm32::*;

pub fn perform(
    operation: Operation,
    instruction: &Instruction,
    following: &Instruction,
    lanes: usize,
) -> bool {
    let continues = following.constants == RIGHT_CONSTANT
        && following.left == instruction.target
        && following.target == instruction.target
        && instruction.constants & (CHECKED | LEFT_CONSTANT) == 0;
    if !continues {
        return false;
    }
    match operation {
        Operation::Add => finish(|x, y| f64x2_add(x, y), instruction, following, lanes),
        Operation::Sub => finish(|x, y| f64x2_sub(x, y), instruction, following, lanes),
        Operation::Mul => finish(|x, y| f64x2_mul(x, y), instruction, following, lanes),
        Operation::NaturalAnd => finish(natural::and, instruction, following, lanes),
        Operation::NaturalXor => finish(natural::xor, instruction, following, lanes),
        _ => false,
    }
}

#[inline(always)]
fn finish(
    first: impl Fn(v128, v128) -> v128,
    instruction: &Instruction,
    following: &Instruction,
    lanes: usize,
) -> bool {
    let frame = Frame::new(instruction, lanes);
    let constant = splat(following.right);
    match Operation::from_code(following.operation) {
        Some(Operation::Add) => frame.binary_from_column(|x, y| f64x2_add(first(x, y), constant)),
        Some(Operation::Mul) => frame.binary_from_column(|x, y| f64x2_mul(first(x, y), constant)),
        Some(Operation::NaturalAnd) => {
            frame.binary_from_column(|x, y| natural::and(first(x, y), constant))
        }
        Some(Operation::NaturalMod) => {
            let reciprocal = splat(following.extra);
            frame.binary_from_column(|x, y| natural::remainder(first(x, y), constant, reciprocal));
        }
        _ => return false,
    }
    true
}

fn splat(address: u32) -> v128 {
    f64x2_splat(slice_at::<f64>(address, 1)[0])
}
