use core::arch::wasm32::*;

const FRACTION_BITS: u32 = 23;
const HALF: i32 = 1 << (FRACTION_BITS - 1);
const RED_CR: i32 = fixed(1.402);
const GREEN_CB: i32 = fixed(-0.344136);
const GREEN_CR: i32 = fixed(-0.714136);
const BLUE_CB: i32 = fixed(1.772);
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

fn shift(blue: v128, red: v128, blue_factor: i32, red_factor: i32) -> v128 {
    let sum = i32x4_add(
        i32x4_mul(blue, i32x4_splat(blue_factor)),
        i32x4_mul(red, i32x4_splat(red_factor)),
    );
    i32x4_shr(i32x4_add(sum, i32x4_splat(HALF)), FRACTION_BITS)
}

fn shifts(blue: &[u8; 8], red: &[u8; 8]) -> Shifts {
    let zero = i16x8_splat(CHROMA_ZERO as i16);
    let blue = i16x8_sub(
        i16x8_extend_low_u8x16(u64x2_splat(u64::from_le_bytes(*blue))),
        zero,
    );
    let red = i16x8_sub(
        i16x8_extend_low_u8x16(u64x2_splat(u64::from_le_bytes(*red))),
        zero,
    );
    let (blue_low, blue_high) = (i32x4_extend_low_i16x8(blue), i32x4_extend_high_i16x8(blue));
    let (red_low, red_high) = (i32x4_extend_low_i16x8(red), i32x4_extend_high_i16x8(red));
    let both = |blue_factor, red_factor| {
        i16x8_narrow_i32x4(
            shift(blue_low, red_low, blue_factor, red_factor),
            shift(blue_high, red_high, blue_factor, red_factor),
        )
    };
    Shifts {
        red: both(0, RED_CR),
        green: both(GREEN_CB, GREEN_CR),
        blue: both(BLUE_CB, 0),
    }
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

fn convert_group(
    luma: &[u8; PIXELS],
    blue: &[u8; PIXELS],
    red: &[u8; PIXELS],
    halvings: usize,
) -> [u8; PIXELS * 3] {
    let near = shifts(blue[..8].try_into().unwrap(), red[..8].try_into().unwrap());
    let (reds, greens, blues) = if halvings == 1 {
        (doubled(near.red), doubled(near.green), doubled(near.blue))
    } else {
        let far = shifts(blue[8..].try_into().unwrap(), red[8..].try_into().unwrap());
        (
            (near.red, far.red),
            (near.green, far.green),
            (near.blue, far.blue),
        )
    };
    let luma = unsafe { v128_load(luma.as_ptr().cast()) };
    interleaved(
        channel(luma, reds.0, reds.1),
        channel(luma, greens.0, greens.1),
        channel(luma, blues.0, blues.1),
    )
}

fn interleaved(red: v128, green: v128, blue: v128) -> [u8; PIXELS * 3] {
    let mixed = [
        i8x16_shuffle::<0, 16, 0, 1, 17, 0, 2, 18, 0, 3, 19, 0, 4, 20, 0, 5>(red, green),
        i8x16_shuffle::<21, 0, 6, 22, 0, 7, 23, 0, 8, 24, 0, 9, 25, 0, 10, 26>(red, green),
        i8x16_shuffle::<0, 11, 27, 0, 12, 28, 0, 13, 29, 0, 14, 30, 0, 15, 31, 0>(red, green),
    ];
    let parts = [
        i8x16_shuffle::<0, 1, 16, 3, 4, 17, 6, 7, 18, 9, 10, 19, 12, 13, 20, 15>(mixed[0], blue),
        i8x16_shuffle::<0, 21, 2, 3, 22, 5, 6, 23, 8, 9, 24, 11, 12, 25, 14, 15>(mixed[1], blue),
        i8x16_shuffle::<26, 1, 2, 27, 4, 5, 28, 7, 8, 29, 10, 11, 30, 13, 14, 31>(mixed[2], blue),
    ];
    let mut bytes = [0; PIXELS * 3];
    for (part, target) in parts.iter().zip(bytes.chunks_exact_mut(16)) {
        unsafe { v128_store(target.as_mut_ptr().cast(), *part) };
    }
    bytes
}

fn padded(values: &[u8]) -> [u8; PIXELS] {
    let mut group = [0; PIXELS];
    let count = values.len().min(PIXELS);
    group[..count].copy_from_slice(&values[..count]);
    group
}

pub fn convert(luma: &[u8], blue: &[u8], red: &[u8], output: &mut [u8], halvings: usize) {
    for (index, (luma, output)) in luma
        .chunks(PIXELS)
        .zip(output.chunks_mut(PIXELS * 3))
        .enumerate()
    {
        let chroma = (index * PIXELS) >> halvings;
        let group = convert_group(
            &padded(luma),
            &padded(&blue[chroma..]),
            &padded(&red[chroma..]),
            halvings,
        );
        output.copy_from_slice(&group[..output.len()]);
    }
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
