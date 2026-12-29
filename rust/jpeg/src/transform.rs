use crate::average::{self, Points};
use crate::block::Block;

pub const SIDE: usize = 8;
pub type Line = [f32; SIDE];

const LEVEL_SHIFT: i32 = 128;
const ROUNDED_LEVEL_SHIFT: f32 = 128.5;
const COS_1: f32 = 0.490_392_64;
const COS_2: f32 = 0.461_939_77;
const COS_3: f32 = 0.415_734_8;
const COS_4: f32 = 0.353_553_4;
const COS_5: f32 = 0.277_785_12;
const COS_6: f32 = 0.191_341_72;
const COS_7: f32 = 0.097_545_16;

pub fn flat(coefficient: i32, points: Points, samples: &mut [u8], stride: usize) {
    let value = ((coefficient.saturating_add(4) >> 3) + LEVEL_SHIFT).clamp(0, 255) as u8;
    for line in samples.chunks_mut(stride).take(points.down) {
        line[..points.across].fill(value);
    }
}

#[inline(never)]
pub fn inverse(block: &mut Block, points: Points, samples: &mut [u8], stride: usize) {
    if !points.are_whole() {
        average::inverse(block, points, samples, stride);
        return;
    }
    let lines = samples.chunks_mut(stride).take(SIDE);
    if block.fills_only_first_row() {
        let row = packed(transform(block.row(0).map(|value| value * COS_4)));
        for line in lines {
            line[..SIDE].copy_from_slice(&row);
        }
        return;
    }
    block.transform_columns(transform);
    for (row, line) in lines.enumerate() {
        let across = transform(block.across(row));
        line[..SIDE].copy_from_slice(&packed(across));
    }
}

#[inline(always)]
pub fn transform(c: Line) -> Line {
    if is_flat(&c) {
        return [c[0] * COS_4; SIDE];
    }
    let sum = (c[0] + c[4]) * COS_4;
    let difference = (c[0] - c[4]) * COS_4;
    let outer = c[2] * COS_2 + c[6] * COS_6;
    let inner = c[2] * COS_6 - c[6] * COS_2;
    let even = [
        sum + outer,
        difference + inner,
        difference - inner,
        sum - outer,
    ];
    let odd = [
        (c[1] * COS_1 + c[3] * COS_3) + (c[5] * COS_5 + c[7] * COS_7),
        (c[1] * COS_3 - c[3] * COS_7) - (c[5] * COS_1 + c[7] * COS_5),
        (c[1] * COS_5 - c[3] * COS_1) + (c[5] * COS_7 + c[7] * COS_3),
        (c[1] * COS_7 - c[3] * COS_5) + (c[5] * COS_3 - c[7] * COS_1),
    ];
    [
        even[0] + odd[0],
        even[1] + odd[1],
        even[2] + odd[2],
        even[3] + odd[3],
        even[3] - odd[3],
        even[2] - odd[2],
        even[1] - odd[1],
        even[0] - odd[0],
    ]
}

#[inline(always)]
fn is_flat(c: &Line) -> bool {
    c[1..].iter().all(|&value| value == 0.0)
}

#[inline(always)]
pub fn sample(value: f32) -> u8 {
    (value + ROUNDED_LEVEL_SHIFT) as u8
}

#[inline(always)]
fn packed(values: Line) -> [u8; SIDE] {
    values.map(sample)
}
