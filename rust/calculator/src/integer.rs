use core::arch::wasm32::*;

const MIN: f64 = i32::MIN as f64;
const MAX: f64 = i32::MAX as f64;
const MANTISSA_BITS: i32 = 52;
const EXPONENT_BIAS: i32 = 1023;
const INTEGER_BITS: i32 = 32;

pub fn saturated(values: v128) -> v128 {
    f64x2_trunc(f64x2_min(
        f64x2_max(values, f64x2_splat(MIN)),
        f64x2_splat(MAX),
    ))
}

#[inline(never)]
pub fn wrap(value: f64) -> i32 {
    let bits = value.to_bits();
    let exponent = ((bits >> MANTISSA_BITS) & 0x7ff) as i32 - EXPONENT_BIAS;
    if !(0..=MANTISSA_BITS + INTEGER_BITS - 1).contains(&exponent) {
        return 0;
    }
    let mantissa = (bits & ((1 << MANTISSA_BITS) - 1)) | (1 << MANTISSA_BITS);
    let magnitude = if exponent <= MANTISSA_BITS {
        mantissa >> (MANTISSA_BITS - exponent)
    } else {
        mantissa << (exponent - MANTISSA_BITS)
    } as i32;
    if value < 0.0 {
        magnitude.wrapping_neg()
    } else {
        magnitude
    }
}

#[inline(never)]
pub fn shift(value: f64, amount: f64) -> f64 {
    let value = value as i32;
    let amount = amount as i32;
    if amount <= -INTEGER_BITS || amount >= INTEGER_BITS {
        return 0.0;
    }
    f64::from(if amount >= 0 {
        value << amount
    } else {
        (value as u32 >> -amount) as i32
    })
}
