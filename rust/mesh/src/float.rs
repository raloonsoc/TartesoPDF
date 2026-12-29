use core::arch::wasm32::{f64x2_extract_lane, f64x2_splat, f64x2_sqrt};

#[inline(always)]
pub fn least(values: [f64; 3]) -> f64 {
    let [first, second, third] = values;
    let least = if second < first { second } else { first };
    if third < least { third } else { least }
}

#[inline(always)]
pub fn most(values: [f64; 3]) -> f64 {
    let [first, second, third] = values;
    let most = if second > first { second } else { first };
    if third > most { third } else { most }
}

#[inline(always)]
pub fn whole_below(value: f64) -> i32 {
    let whole = value as i32;
    whole - i32::from(f64::from(whole) > value)
}

#[inline(always)]
pub fn whole_above(value: f64) -> i32 {
    let whole = value as i32;
    whole + i32::from(f64::from(whole) < value)
}

#[inline(always)]
pub fn within(value: f64, low: i32, high: i32) -> f64 {
    let (low, high) = (f64::from(low), f64::from(high));
    if value < low {
        low
    } else if value > high {
        high
    } else {
        value
    }
}

#[inline(never)]
pub fn length(x: f64, y: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(x * x + y * y)))
}
