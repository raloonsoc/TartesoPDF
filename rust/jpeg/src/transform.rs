use crate::average::{self, Points};
use crate::layout::BLOCK_AREA;
use core::arch::wasm32::*;

pub const SIDE: usize = 8;
const LEVEL_SHIFT: i32 = 128;
const ROUNDED_LEVEL_SHIFT: f32 = 128.5;
const COS_1: f32 = 0.490_392_64;
const COS_2: f32 = 0.461_939_77;
const COS_3: f32 = 0.415_734_8;
const COS_4: f32 = 0.353_553_4;
const COS_5: f32 = 0.277_785_12;
const COS_6: f32 = 0.191_341_72;
const COS_7: f32 = 0.097_545_16;

pub type Lanes = [v128; SIDE];

pub fn flat(
    coefficient: i16,
    quantization: u16,
    points: Points,
    samples: &mut [u8],
    stride: usize,
) {
    let scaled = i32::from(coefficient).saturating_mul(i32::from(quantization));
    let value = ((scaled.saturating_add(4) >> 3) + LEVEL_SHIFT).clamp(0, 255) as u8;
    for line in samples.chunks_mut(stride).take(points.down) {
        line[..points.across].fill(value);
    }
}

pub fn inverse(
    block: &[i16; BLOCK_AREA],
    quantization: &[u16; BLOCK_AREA],
    points: Points,
    samples: &mut [u8],
    stride: usize,
) {
    let mut left = [f32x4_splat(0.0); SIDE];
    let mut right = left;
    for row in 0..SIDE {
        (left[row], right[row]) = dequantized(block, quantization, row);
    }
    if !points.are_whole() {
        average::inverse(left, right, points, samples, stride);
        return;
    }
    let left = transform(left);
    let right = transform(right);
    let upper = transform(transposed(&left[..4], &right[..4]));
    let lower = transform(transposed(&left[4..], &right[4..]));
    store(&upper, samples, stride);
    store(&lower, &mut samples[4 * stride..], stride);
}

fn dequantized(
    block: &[i16; BLOCK_AREA],
    quantization: &[u16; BLOCK_AREA],
    row: usize,
) -> (v128, v128) {
    let start = row * SIDE;
    let values: &[i16; SIDE] = block[start..start + SIDE].try_into().unwrap();
    let factors: &[u16; SIDE] = quantization[start..start + SIDE].try_into().unwrap();
    let (values, factors) = unsafe {
        (
            v128_load(values.as_ptr().cast()),
            v128_load(factors.as_ptr().cast()),
        )
    };
    (
        f32x4_mul(
            f32x4_convert_i32x4(i32x4_extend_low_i16x8(values)),
            f32x4_convert_i32x4(u32x4_extend_low_u16x8(factors)),
        ),
        f32x4_mul(
            f32x4_convert_i32x4(i32x4_extend_high_i16x8(values)),
            f32x4_convert_i32x4(u32x4_extend_high_u16x8(factors)),
        ),
    )
}

fn weighted(terms: [(v128, f32); 4]) -> v128 {
    let products = terms.map(|(value, weight)| f32x4_mul(value, f32x4_splat(weight)));
    f32x4_add(
        f32x4_add(products[0], products[1]),
        f32x4_add(products[2], products[3]),
    )
}

pub fn transform(c: Lanes) -> Lanes {
    let quarter = f32x4_splat(COS_4);
    let sum = f32x4_mul(f32x4_add(c[0], c[4]), quarter);
    let difference = f32x4_mul(f32x4_sub(c[0], c[4]), quarter);
    let outer = f32x4_add(
        f32x4_mul(c[2], f32x4_splat(COS_2)),
        f32x4_mul(c[6], f32x4_splat(COS_6)),
    );
    let inner = f32x4_sub(
        f32x4_mul(c[2], f32x4_splat(COS_6)),
        f32x4_mul(c[6], f32x4_splat(COS_2)),
    );
    let even = [
        f32x4_add(sum, outer),
        f32x4_add(difference, inner),
        f32x4_sub(difference, inner),
        f32x4_sub(sum, outer),
    ];
    let odd = [
        weighted([(c[1], COS_1), (c[3], COS_3), (c[5], COS_5), (c[7], COS_7)]),
        weighted([
            (c[1], COS_3),
            (c[3], -COS_7),
            (c[5], -COS_1),
            (c[7], -COS_5),
        ]),
        weighted([(c[1], COS_5), (c[3], -COS_1), (c[5], COS_7), (c[7], COS_3)]),
        weighted([(c[1], COS_7), (c[3], -COS_5), (c[5], COS_3), (c[7], -COS_1)]),
    ];
    [
        f32x4_add(even[0], odd[0]),
        f32x4_add(even[1], odd[1]),
        f32x4_add(even[2], odd[2]),
        f32x4_add(even[3], odd[3]),
        f32x4_sub(even[3], odd[3]),
        f32x4_sub(even[2], odd[2]),
        f32x4_sub(even[1], odd[1]),
        f32x4_sub(even[0], odd[0]),
    ]
}

pub fn transposed(left: &[v128], right: &[v128]) -> Lanes {
    let near = square([left[0], left[1], left[2], left[3]]);
    let far = square([right[0], right[1], right[2], right[3]]);
    [
        near[0], near[1], near[2], near[3], far[0], far[1], far[2], far[3],
    ]
}

fn square(rows: [v128; 4]) -> [v128; 4] {
    let low01 = i32x4_shuffle::<0, 4, 1, 5>(rows[0], rows[1]);
    let high01 = i32x4_shuffle::<2, 6, 3, 7>(rows[0], rows[1]);
    let low23 = i32x4_shuffle::<0, 4, 1, 5>(rows[2], rows[3]);
    let high23 = i32x4_shuffle::<2, 6, 3, 7>(rows[2], rows[3]);
    [
        i64x2_shuffle::<0, 2>(low01, low23),
        i64x2_shuffle::<1, 3>(low01, low23),
        i64x2_shuffle::<0, 2>(high01, high23),
        i64x2_shuffle::<1, 3>(high01, high23),
    ]
}

fn store(columns: &Lanes, samples: &mut [u8], stride: usize) {
    for (row, line) in rows(columns).iter().zip(samples.chunks_mut(stride)) {
        line[..SIDE].copy_from_slice(&row.to_le_bytes());
    }
}

pub fn rows(columns: &Lanes) -> [u64; 4] {
    let left = square([columns[0], columns[1], columns[2], columns[3]]);
    let right = square([columns[4], columns[5], columns[6], columns[7]]);
    let shift = f32x4_splat(ROUNDED_LEVEL_SHIFT);
    let mut bytes = [0; 4];
    for (row, bytes) in bytes.iter_mut().enumerate() {
        let near = i32x4_trunc_sat_f32x4(f32x4_add(left[row], shift));
        let far = i32x4_trunc_sat_f32x4(f32x4_add(right[row], shift));
        let words = i16x8_narrow_i32x4(near, far);
        *bytes = u64x2_extract_lane::<0>(u8x16_narrow_i16x8(words, words));
    }
    bytes
}
