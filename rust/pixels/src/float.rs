use core::arch::wasm32::*;

pub trait Rounding {
    fn round_up(self) -> Self;
}

impl Rounding for f64 {
    fn round_up(self) -> Self {
        f64x2_extract_lane::<0>(f64x2_ceil(f64x2_splat(self)))
    }
}

impl Rounding for f32 {
    fn round_up(self) -> Self {
        f32x4_extract_lane::<0>(f32x4_ceil(f32x4_splat(self)))
    }
}

pub fn round_down(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_floor(f64x2_splat(value)))
}

pub fn square_root(value: f64) -> f64 {
    f64x2_extract_lane::<0>(f64x2_sqrt(f64x2_splat(value)))
}
