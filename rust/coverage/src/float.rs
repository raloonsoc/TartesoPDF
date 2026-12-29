#[inline(always)]
pub fn at_least(value: f64, limit: f64) -> f64 {
    if value < limit { limit } else { value }
}

#[inline(always)]
pub fn at_most(value: f64, limit: f64) -> f64 {
    if value > limit { limit } else { value }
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
