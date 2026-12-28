use core::arch::wasm32::*;

const ALPHA: f32 = -1.586_134_3;
const BETA: f32 = -0.052_980_12;
const GAMMA: f32 = 0.882_911_1;
const DELTA: f32 = 0.443_506_85;
const LOW_SCALE: f32 = 1.230_174_1;
const HIGH_SCALE: f32 = 1.0 / LOW_SCALE;
const LANES: usize = 4;

pub enum Lift {
    Scaled(f32),
    Update,
    Predict,
}

impl Lift {
    pub fn new(code: u32) -> Self {
        match code {
            0 => Self::Scaled(DELTA),
            1 => Self::Scaled(GAMMA),
            2 => Self::Scaled(BETA),
            3 => Self::Scaled(ALPHA),
            4 => Self::Update,
            _ => Self::Predict,
        }
    }
}

pub fn scale(row: &mut [f32], high: bool) {
    let factor = if high { HIGH_SCALE } else { LOW_SCALE };
    for value in row {
        *value *= factor;
    }
}

pub fn lift_floats(target: &mut [f32], above: &[f32], below: &[f32], factor: f32) {
    for ((value, above), below) in target.iter_mut().zip(above).zip(below) {
        *value -= factor * (above + below);
    }
}

pub fn update(target: &mut [i32], above: &[i32], below: &[i32]) {
    for ((value, &above), &below) in target.iter_mut().zip(above).zip(below) {
        *value = updated(*value, above, below);
    }
}

pub fn predict(target: &mut [i32], above: &[i32], below: &[i32]) {
    for ((value, &above), &below) in target.iter_mut().zip(above).zip(below) {
        *value = predicted(*value, above, below);
    }
}

pub fn float_row(row: &mut [f32], parity: usize) {
    let factors = if parity == 0 {
        [LOW_SCALE, HIGH_SCALE]
    } else {
        [HIGH_SCALE, LOW_SCALE]
    };
    for pair in row.chunks_mut(2) {
        for (value, factor) in pair.iter_mut().zip(factors) {
            *value *= factor;
        }
    }
    for (first, factor) in [
        (parity, DELTA),
        (parity ^ 1, GAMMA),
        (parity, BETA),
        (parity ^ 1, ALPHA),
    ] {
        let wide = f32x4_splat(factor);
        lift_alternate(
            row,
            first,
            |value, before, after| value - factor * (before + after),
            |value, before, after| f32x4_sub(value, f32x4_mul(wide, f32x4_add(before, after))),
        );
    }
}

pub fn integer_row(row: &mut [i32], parity: usize) {
    lift_alternate(row, parity, updated, |value, before, after| {
        let sum = i32x4_add(i32x4_add(before, after), i32x4_splat(2));
        i32x4_sub(value, i32x4_shr(sum, 2))
    });
    lift_alternate(row, parity ^ 1, predicted, |value, before, after| {
        i32x4_add(value, i32x4_shr(i32x4_add(before, after), 1))
    });
}

fn updated(value: i32, before: i32, after: i32) -> i32 {
    value.wrapping_sub(before.wrapping_add(after).wrapping_add(2) >> 2)
}

fn predicted(value: i32, before: i32, after: i32) -> i32 {
    value.wrapping_add(before.wrapping_add(after) >> 1)
}

#[inline(always)]
fn lift_alternate<T: Copy>(
    row: &mut [T],
    first: usize,
    one: impl Fn(T, T, T) -> T,
    four: impl Fn(v128, v128, v128) -> v128,
) {
    const { assert!(size_of::<T>() * LANES == size_of::<v128>()) };
    let last = row.len() - 1;
    let mut index = first;
    if index == 0 {
        row[0] = one(row[0], row[1], row[1]);
        index = 2;
    }
    if index > last {
        return;
    }
    let mut carried = unsafe { v128_load32_splat(row.as_ptr().add(index - 1).cast()) };
    while index + 2 * LANES <= last {
        let window: *mut v128 = row[index..index + 2 * LANES].as_mut_ptr().cast();
        unsafe {
            let (low, high) = (v128_load(window), v128_load(window.add(1)));
            let values = i32x4_shuffle::<0, 2, 4, 6>(low, high);
            let after = i32x4_shuffle::<1, 3, 5, 7>(low, high);
            let before = i32x4_shuffle::<3, 4, 5, 6>(carried, after);
            let lifted = four(values, before, after);
            v128_store(window, i32x4_shuffle::<0, 4, 1, 5>(lifted, after));
            v128_store(window.add(1), i32x4_shuffle::<2, 6, 3, 7>(lifted, after));
            carried = after;
        }
        index += 2 * LANES;
    }
    while index < last {
        row[index] = one(row[index], row[index - 1], row[index + 1]);
        index += 2;
    }
    if index == last {
        row[last] = one(row[last], row[last - 1], row[last - 1]);
    }
}
