use core::arch::wasm32::*;

const RED_FROM_V: f32 = 1.402;
const GREEN_FROM_U: f32 = 0.344_13;
const GREEN_FROM_V: f32 = 0.714_14;
const BLUE_FROM_U: f32 = 1.772;
const LANES: usize = 4;
const BYTE_DEPTH: u32 = 8;

pub fn integers(first: &mut [i32], second: &mut [i32], third: &mut [i32]) {
    for ((first, second), third) in first.iter_mut().zip(second).zip(third) {
        let (u, v) = (*second, *third);
        let green = first.wrapping_sub(u.wrapping_add(v) >> 2);
        *first = v.wrapping_add(green);
        *second = green;
        *third = u.wrapping_add(green);
    }
}

pub fn floats(first: &mut [f32], second: &mut [f32], third: &mut [f32]) {
    for ((first, second), third) in first.iter_mut().zip(second).zip(third) {
        let (luma, u, v) = (*first, *second, *third);
        *first = luma + RED_FROM_V * v;
        *second = luma - GREEN_FROM_U * u - GREEN_FROM_V * v;
        *third = luma + BLUE_FROM_U * u;
    }
}

pub fn store_integers(samples: &[i32], output: &mut [u8], depth: u32) {
    let offset = i32x4_splat(1 << (depth - 1));
    store(samples, output, depth, 0, |values| {
        i32x4_add_sat(values, offset)
    });
}

pub fn store_floats(samples: &[f32], output: &mut [u8], depth: u32) {
    let offset = f32x4_splat((1 << (depth - 1)) as f32 + 0.5);
    store(samples, output, depth, 0.0, |values| {
        i32x4_trunc_sat_f32x4(f32x4_floor(f32x4_add(values, offset)))
    });
}

fn i32x4_add_sat(values: v128, offset: v128) -> v128 {
    let limited = i32x4_min(values, i32x4_splat(i32::MAX / 2));
    i32x4_add(limited, offset)
}

fn store<T: Copy>(
    samples: &[T],
    output: &mut [u8],
    depth: u32,
    zero: T,
    convert: impl Fn(v128) -> v128,
) {
    const { assert!(size_of::<T>() * LANES == size_of::<v128>()) };
    let maximum = i32x4_splat((1 << depth) - 1);
    let bytes = if depth > BYTE_DEPTH { 2 } else { 1 };
    let write = |values: &[T; LANES], cells: &mut [u8]| {
        let loaded = unsafe { v128_load(values.as_ptr().cast()) };
        let limited = i32x4_max(i32x4_min(convert(loaded), maximum), i32x4_splat(0));
        let words = u16x8_narrow_i32x4(limited, limited);
        if bytes == 2 {
            cells.copy_from_slice(&u64x2_extract_lane::<0>(words).to_le_bytes());
        } else {
            let narrowed = u8x16_narrow_i16x8(words, words);
            cells.copy_from_slice(&u32x4_extract_lane::<0>(narrowed).to_le_bytes());
        }
    };
    let (whole, rest) = samples.as_chunks::<LANES>();
    let mut cells = output.chunks_exact_mut(LANES * bytes);
    for (values, cells) in whole.iter().zip(&mut cells) {
        write(values, cells);
    }
    if let (false, Some(cells)) = (rest.is_empty(), cells.next()) {
        let mut values = [zero; LANES];
        values[..rest.len()].copy_from_slice(rest);
        write(&values, cells);
    }
}
