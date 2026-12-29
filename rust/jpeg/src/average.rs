use crate::block::Block;
use crate::transform::{self, Line, SIDE};

const MEAN: f32 = 0.353_553_4;
const HALF_COS: [f32; SIDE] = [
    0.5,
    0.490_392_64,
    0.461_939_77,
    0.415_734_8,
    0.353_553_4,
    0.277_785_12,
    0.191_341_72,
    0.097_545_16,
];
const COS_1_OF_8: f32 = 0.923_879_5;
const COS_2_OF_8: f32 = core::f32::consts::FRAC_1_SQRT_2;
const COS_3_OF_8: f32 = 0.382_683_43;

#[derive(Clone, Copy)]
pub struct Points {
    pub across: usize,
    pub down: usize,
}

impl Points {
    pub fn are_whole(self) -> bool {
        self.across == SIDE && self.down == SIDE
    }
}

#[inline(never)]
pub fn inverse(block: &mut Block, points: Points, samples: &mut [u8], stride: usize) {
    block.transform_columns(|column| reduced(column, points.down));
    for (row, line) in samples.chunks_mut(stride).take(points.down).enumerate() {
        let means = reduced(block.across(row), points.across);
        for (sample, mean) in line[..points.across].iter_mut().zip(means) {
            *sample = transform::sample(mean);
        }
    }
}

#[inline(always)]
fn reduced(c: Line, points: usize) -> Line {
    match points {
        1 => [c[0] * MEAN; SIDE],
        2 => pairs_of_pairs(&c),
        4 => pairs(&c),
        _ => transform::transform(c),
    }
}

#[inline(always)]
fn folded(c: &Line, index: usize) -> f32 {
    c[index] * HALF_COS[index] - c[SIDE - index] * HALF_COS[SIDE - index]
}

#[inline(always)]
fn pairs(c: &Line) -> Line {
    let mean = c[0] * MEAN;
    let (first, second, third) = (folded(c, 1), folded(c, 2) * COS_2_OF_8, folded(c, 3));
    let outer = first * COS_1_OF_8 + third * COS_3_OF_8;
    let inner = first * COS_3_OF_8 - third * COS_1_OF_8;
    let (high, low) = (mean + second, mean - second);
    let mut means = [0.0; SIDE];
    means[0] = high + outer;
    means[1] = low + inner;
    means[2] = low - inner;
    means[3] = high - outer;
    means
}

#[inline(always)]
fn pairs_of_pairs(c: &Line) -> Line {
    let mean = c[0] * MEAN;
    let slope = (folded(c, 1) * COS_1_OF_8 - folded(c, 3) * COS_3_OF_8) * COS_2_OF_8;
    let mut means = [0.0; SIDE];
    means[0] = mean + slope;
    means[1] = mean - slope;
    means
}
