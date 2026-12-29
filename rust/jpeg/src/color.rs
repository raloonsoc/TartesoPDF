use core::arch::wasm32::*;

const FRACTION_BITS: u32 = 23;
const HALF: i32 = 1 << (FRACTION_BITS - 1);
const RED_CR_REST: i16 = 13174;
const BLUE_CB_REST: i16 = -7474;
const GREEN_CB: i32 = fixed(-0.344136);
const GREEN_CR: i32 = fixed(-0.714136);
const CHROMA_ZERO: i32 = 128;
const PIXELS: usize = 16;

const fn fixed(factor: f64) -> i32 {
    let scaled = factor * (1u32 << FRACTION_BITS) as f64;
    (if scaled < 0.0 {
        scaled - 0.5
    } else {
        scaled + 0.5
    }) as i32
}

struct Shifts {
    red: v128,
    green: v128,
    blue: v128,
}

fn green_shift(blue: v128, red: v128) -> v128 {
    let sum = i32x4_add(
        i32x4_mul(blue, i32x4_splat(GREEN_CB)),
        i32x4_mul(red, i32x4_splat(GREEN_CR)),
    );
    i32x4_shr(i32x4_add(sum, i32x4_splat(HALF)), FRACTION_BITS)
}

fn shifts(blue: v128, red: v128) -> Shifts {
    let red_rest = i16x8_q15mulr_sat(red, i16x8_splat(RED_CR_REST));
    let blue_rest = i16x8_q15mulr_sat(blue, i16x8_splat(BLUE_CB_REST));
    Shifts {
        red: i16x8_add(red, red_rest),
        green: i16x8_narrow_i32x4(
            green_shift(i32x4_extend_low_i16x8(blue), i32x4_extend_low_i16x8(red)),
            green_shift(i32x4_extend_high_i16x8(blue), i32x4_extend_high_i16x8(red)),
        ),
        blue: i16x8_add(i16x8_add(blue, blue), blue_rest),
    }
}

fn centered(values: v128) -> (v128, v128) {
    let zero = i16x8_splat(CHROMA_ZERO as i16);
    (
        i16x8_sub(i16x8_extend_low_u8x16(values), zero),
        i16x8_sub(i16x8_extend_high_u8x16(values), zero),
    )
}

fn channel(luma: v128, low: v128, high: v128) -> v128 {
    u8x16_narrow_i16x8(
        i16x8_add(i16x8_extend_low_u8x16(luma), low),
        i16x8_add(i16x8_extend_high_u8x16(luma), high),
    )
}

fn doubled(values: v128) -> (v128, v128) {
    (
        i16x8_shuffle::<0, 0, 1, 1, 2, 2, 3, 3>(values, values),
        i16x8_shuffle::<4, 4, 5, 5, 6, 6, 7, 7>(values, values),
    )
}

fn convert_group(luma: v128, blue: v128, red: v128, halvings: usize) -> [v128; 3] {
    let (blue_near, blue_far) = centered(blue);
    let (red_near, red_far) = centered(red);
    let near = shifts(blue_near, red_near);
    let (reds, greens, blues) = if halvings == 1 {
        (doubled(near.red), doubled(near.green), doubled(near.blue))
    } else {
        let far = shifts(blue_far, red_far);
        (
            (near.red, far.red),
            (near.green, far.green),
            (near.blue, far.blue),
        )
    };
    interleaved(
        channel(luma, reds.0, reds.1),
        channel(luma, greens.0, greens.1),
        channel(luma, blues.0, blues.1),
    )
}

fn interleaved(red: v128, green: v128, blue: v128) -> [v128; 3] {
    let mixed = [
        i8x16_shuffle::<0, 16, 0, 1, 17, 0, 2, 18, 0, 3, 19, 0, 4, 20, 0, 5>(red, green),
        i8x16_shuffle::<21, 0, 6, 22, 0, 7, 23, 0, 8, 24, 0, 9, 25, 0, 10, 26>(red, green),
        i8x16_shuffle::<0, 11, 27, 0, 12, 28, 0, 13, 29, 0, 14, 30, 0, 15, 31, 0>(red, green),
    ];
    [
        i8x16_shuffle::<0, 1, 16, 3, 4, 17, 6, 7, 18, 9, 10, 19, 12, 13, 20, 15>(mixed[0], blue),
        i8x16_shuffle::<0, 21, 2, 3, 22, 5, 6, 23, 8, 9, 24, 11, 12, 25, 14, 15>(mixed[1], blue),
        i8x16_shuffle::<26, 1, 2, 27, 4, 5, 28, 7, 8, 29, 10, 11, 30, 13, 14, 31>(mixed[2], blue),
    ]
}

fn load(values: &[u8; PIXELS]) -> v128 {
    unsafe { v128_load(values.as_ptr().cast()) }
}

fn store(target: &mut [u8; PIXELS], values: v128) {
    unsafe { v128_store(target.as_mut_ptr().cast(), values) }
}

fn padded(values: &[u8]) -> v128 {
    let mut group = [0; PIXELS];
    let count = values.len().min(PIXELS);
    group[..count].copy_from_slice(&values[..count]);
    load(&group)
}

fn chroma_group(values: &[u8]) -> v128 {
    values.first_chunk().map_or_else(|| padded(values), load)
}

pub fn convert(luma: &[u8], blue: &[u8], red: &[u8], output: &mut [u8], halvings: usize) {
    let (groups, luma_rest) = luma.as_chunks::<PIXELS>();
    let (targets, output_rest) = output.as_chunks_mut::<{ PIXELS * 3 }>();
    let step = PIXELS >> halvings;
    for ((index, luma), target) in groups.iter().enumerate().zip(targets) {
        let start = index * step;
        let parts = convert_group(
            load(luma),
            chroma_group(&blue[start..]),
            chroma_group(&red[start..]),
            halvings,
        );
        for (part, target) in parts.iter().zip(target.as_chunks_mut().0) {
            store(target, *part);
        }
    }
    if luma_rest.is_empty() {
        return;
    }
    let start = groups.len() * step;
    let parts = convert_group(
        padded(luma_rest),
        padded(&blue[start..]),
        padded(&red[start..]),
        halvings,
    );
    let mut last = [0; PIXELS * 3];
    for (part, target) in parts.iter().zip(last.as_chunks_mut().0) {
        store(target, *part);
    }
    output_rest.copy_from_slice(&last[..output_rest.len()]);
}

pub fn complement_with_black(colors: &[u8], black: &[u8], output: &mut [u8]) {
    for ((color, black), output) in colors
        .as_chunks::<3>()
        .0
        .iter()
        .zip(black)
        .zip(output.as_chunks_mut::<4>().0)
    {
        *output = [!color[0], !color[1], !color[2], *black];
    }
}
