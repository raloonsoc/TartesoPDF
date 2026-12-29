use core::arch::wasm32::*;

const DEGREES_PER_RADIAN: f64 = 180.0 / core::f64::consts::PI;
const QUARTERS_PER_RADIAN: f64 = core::f64::consts::FRAC_2_PI;
const QUARTER_HIGH: f64 = 1.570_796_326_734_125_6;
const QUARTER_LOW: f64 = 6.077_100_506_506_192e-11;
const INTEGER_IN_LOW_BITS: f64 = (3_u64 << 51) as f64;
const MAX_DEGREES: f64 = 9e7;
const LAST_BIT: u32 = 63;

const SINE: [f64; 6] = [
    -1.666_666_666_666_663_2e-1,
    8.333_333_333_322_49e-3,
    -1.984_126_982_985_795e-4,
    2.755_731_370_707_006_8e-6,
    -2.505_076_025_340_686_3e-8,
    1.589_690_995_211_55e-10,
];
const COSINE: [f64; 6] = [
    4.166_666_666_666_66e-2,
    -1.388_888_888_887_411e-3,
    2.480_158_728_947_673e-5,
    -2.755_731_435_139_066_3e-7,
    2.087_572_321_298_175e-9,
    -1.135_964_755_778_819_5e-11,
];

#[derive(Clone, Copy)]
pub enum Phase {
    Sine = 0,
    Cosine = 1,
}

#[inline(never)]
pub fn within_reach(degrees: &[v128]) -> bool {
    let limit = f64x2_splat(MAX_DEGREES);
    let beyond = degrees.iter().fold(f64x2_splat(0.0), |beyond, value| {
        v128_or(beyond, f64x2_gt(f64x2_abs(*value), limit))
    });
    !v128_any_true(beyond)
}

#[inline(always)]
pub fn circular(degrees: v128, phase: Phase) -> v128 {
    let radians = f64x2_div(degrees, f64x2_splat(DEGREES_PER_RADIAN));
    let shifted = plus(times(radians, QUARTERS_PER_RADIAN), INTEGER_IN_LOW_BITS);
    let turned = plus(shifted, -INTEGER_IN_LOW_BITS);
    let near = f64x2_sub(radians, times(turned, QUARTER_HIGH));
    let correction = times(turned, QUARTER_LOW);
    let angle = f64x2_sub(near, correction);
    let rest = f64x2_sub(f64x2_sub(near, angle), correction);
    let quadrant = i64x2_add(shifted, i64x2_splat(phase as i64));
    let odd = i64x2_shr(i64x2_shl(quadrant, LAST_BIT), LAST_BIT);
    let sign = i64x2_shl(u64x2_shr(quadrant, 1), LAST_BIT);
    let value = v128_bitselect(cosine(angle, rest), sine(angle, rest), odd);
    v128_xor(value, sign)
}

#[inline(always)]
fn times(value: v128, factor: f64) -> v128 {
    f64x2_mul(value, f64x2_splat(factor))
}

#[inline(always)]
fn plus(value: v128, term: f64) -> v128 {
    f64x2_add(value, f64x2_splat(term))
}

#[inline(always)]
fn quadratic(square: v128, coefficients: &[f64]) -> v128 {
    let inner = plus(times(square, coefficients[2]), coefficients[1]);
    plus(f64x2_mul(square, inner), coefficients[0])
}

#[inline(always)]
fn sine(angle: v128, rest: v128) -> v128 {
    let square = f64x2_mul(angle, angle);
    let sixth = f64x2_mul(square, f64x2_mul(square, square));
    let last = plus(times(square, SINE[5]), SINE[4]);
    let tail = f64x2_add(quadratic(square, &SINE[1..4]), f64x2_mul(sixth, last));
    let cube = f64x2_mul(square, angle);
    let bend = f64x2_sub(times(rest, 0.5), f64x2_mul(cube, tail));
    let fall = f64x2_sub(f64x2_mul(square, bend), rest);
    f64x2_sub(angle, f64x2_sub(fall, times(cube, SINE[0])))
}

#[inline(always)]
fn cosine(angle: v128, rest: v128) -> v128 {
    let one = f64x2_splat(1.0);
    let square = f64x2_mul(angle, angle);
    let fourth = f64x2_mul(square, square);
    let tail = f64x2_add(
        f64x2_mul(square, quadratic(square, &COSINE[..3])),
        f64x2_mul(f64x2_mul(fourth, fourth), quadratic(square, &COSINE[3..])),
    );
    let half = times(square, 0.5);
    let base = f64x2_sub(one, half);
    let lost = f64x2_sub(f64x2_sub(one, base), half);
    let gained = f64x2_sub(f64x2_mul(square, tail), f64x2_mul(angle, rest));
    f64x2_add(base, f64x2_add(lost, gained))
}
