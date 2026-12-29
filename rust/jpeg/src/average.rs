use crate::transform::{self, Lanes, SIDE, transposed};
use core::arch::wasm32::*;

const GROUP: usize = 4;
const NOTHING: Lanes = [f32x4(0.0, 0.0, 0.0, 0.0); SIDE];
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

pub fn inverse(left: Lanes, right: Lanes, points: Points, samples: &mut [u8], stride: usize) {
    let left = reduced(left, points.down);
    let right = reduced(right, points.down);
    for (group, samples) in samples
        .chunks_mut(GROUP * stride)
        .enumerate()
        .take(points.down.div_ceil(GROUP))
    {
        let rows = group * GROUP..(group + 1) * GROUP;
        let columns = reduced(transposed(&left[rows.clone()], &right[rows]), points.across);
        let lines = samples.chunks_mut(stride).take(points.down.min(GROUP));
        for (row, line) in transform::rows(&columns).iter().zip(lines) {
            line[..points.across].copy_from_slice(&row.to_le_bytes()[..points.across]);
        }
    }
}

fn reduced(c: Lanes, points: usize) -> Lanes {
    match points {
        1 => {
            let mut means = NOTHING;
            means[0] = f32x4_mul(c[0], f32x4_splat(MEAN));
            means
        }
        2 => pairs_of_pairs(c),
        4 => pairs(c),
        _ => transform::transform(c),
    }
}

fn folded(c: &Lanes, index: usize) -> v128 {
    f32x4_sub(
        f32x4_mul(c[index], f32x4_splat(HALF_COS[index])),
        f32x4_mul(c[SIDE - index], f32x4_splat(HALF_COS[SIDE - index])),
    )
}

fn pairs(c: Lanes) -> Lanes {
    let mean = f32x4_mul(c[0], f32x4_splat(MEAN));
    let (first, second, third) = (folded(&c, 1), folded(&c, 2), folded(&c, 3));
    let second = f32x4_mul(second, f32x4_splat(COS_2_OF_8));
    let outer = f32x4_add(
        f32x4_mul(first, f32x4_splat(COS_1_OF_8)),
        f32x4_mul(third, f32x4_splat(COS_3_OF_8)),
    );
    let inner = f32x4_sub(
        f32x4_mul(first, f32x4_splat(COS_3_OF_8)),
        f32x4_mul(third, f32x4_splat(COS_1_OF_8)),
    );
    let (high, low) = (f32x4_add(mean, second), f32x4_sub(mean, second));
    let mut means = NOTHING;
    means[0] = f32x4_add(high, outer);
    means[1] = f32x4_add(low, inner);
    means[2] = f32x4_sub(low, inner);
    means[3] = f32x4_sub(high, outer);
    means
}

fn pairs_of_pairs(c: Lanes) -> Lanes {
    let mean = f32x4_mul(c[0], f32x4_splat(MEAN));
    let slope = f32x4_mul(
        f32x4_sub(
            f32x4_mul(folded(&c, 1), f32x4_splat(COS_1_OF_8)),
            f32x4_mul(folded(&c, 3), f32x4_splat(COS_3_OF_8)),
        ),
        f32x4_splat(COS_2_OF_8),
    );
    let mut means = NOTHING;
    means[0] = f32x4_add(mean, slope);
    means[1] = f32x4_sub(mean, slope);
    means
}
