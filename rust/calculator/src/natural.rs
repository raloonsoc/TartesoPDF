use core::arch::wasm32::*;

const INTEGER_BIAS: f64 = (1u64 << 52) as f64;

#[inline(always)]
fn biased(value: v128) -> v128 {
    f64x2_add(value, f64x2_splat(INTEGER_BIAS))
}

#[inline(always)]
fn unbiased(value: v128) -> v128 {
    f64x2_sub(value, f64x2_splat(INTEGER_BIAS))
}

#[inline(always)]
pub fn and(left: v128, right: v128) -> v128 {
    unbiased(v128_and(biased(left), biased(right)))
}

#[inline(always)]
pub fn or(left: v128, right: v128) -> v128 {
    unbiased(v128_or(biased(left), biased(right)))
}

#[inline(always)]
pub fn xor(left: v128, right: v128) -> v128 {
    let mantissa = v128_xor(biased(left), biased(right));
    unbiased(v128_or(mantissa, f64x2_splat(INTEGER_BIAS)))
}

#[inline(always)]
pub fn remainder(dividend: v128, divisor: v128, reciprocal: v128) -> v128 {
    let quotient = f64x2_trunc(f64x2_mul(dividend, reciprocal));
    f64x2_sub(dividend, f64x2_mul(quotient, divisor))
}
