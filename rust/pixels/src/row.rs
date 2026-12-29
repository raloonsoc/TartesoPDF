use crate::blend::{Ink, channels, packed};
use crate::layout::MIN_COVERAGE;
use crate::mix::{self, NORMAL};
use core::arch::wasm32::*;

pub const MAX_CHANNEL: f32 = 255.0;
const FULL_WEIGHT: f32 = 1.0 - 1e-6;
pub const HALF_BYTE: f32 = 0.5 / 255.0;

pub fn blend_colors(target: &mut [u32], colors: &[v128], weights: &[f32], opacity: f32, mode: u32) {
    for ((pixel, &color), &weight) in target.iter_mut().zip(colors).zip(weights) {
        if weight <= 0.0 {
            continue;
        }
        let coverage = weight * f32x4_extract_lane::<3>(color);
        if coverage.is_nan() || coverage <= MIN_COVERAGE {
            continue;
        }
        if mode != NORMAL {
            let source = f32x4_div(color, f32x4_splat(MAX_CHANNEL));
            *pixel = mix::over(*pixel, source, coverage * opacity, mode);
        } else {
            *pixel = Ink::sampled(color, opacity).over(*pixel, coverage);
        }
    }
}

pub fn blend_bytes(target: &mut [u32], colors: &[u32], weights: Option<&[f32]>, opacity: f32) {
    for (index, (pixel, &color)) in target.iter_mut().zip(colors).enumerate() {
        if color >> 24 == 0 {
            continue;
        }
        let weight = weights.map_or(1.0, |weights| weights[index]);
        let coverage = weight * (color >> 24) as f32 / MAX_CHANNEL;
        if coverage > MIN_COVERAGE {
            *pixel = Ink::new(color & 0x00ff_ffff, opacity).over(*pixel, coverage);
        }
    }
}

pub fn merge_bytes(target: &mut [u32], layer: &[u32], weights: Option<&[f32]>, opacity: f32) {
    for (index, (pixel, &color)) in target.iter_mut().zip(layer).enumerate() {
        if *pixel == color && color >> 24 != 0 {
            continue;
        }
        let factor = weights.map_or(1.0, |weights| weights[index]) * opacity;
        if factor > 0.0 {
            *pixel = merged(*pixel, color, factor);
        }
    }
}

fn merged(backdrop: u32, layer: u32, factor: f32) -> u32 {
    if layer >> 24 == 255 && (factor >= FULL_WEIGHT || backdrop >> 24 == 0) {
        let alpha = (factor.min(1.0) * MAX_CHANNEL + 0.5) as u32;
        return if alpha == 0 {
            0
        } else {
            layer & 0x00ff_ffff | alpha << 24
        };
    }
    let below = premultiplied(backdrop);
    let step = f32x4_mul(
        f32x4_sub(premultiplied(layer), below),
        f32x4_splat(factor.min(1.0)),
    );
    let mixed = f32x4_add(below, step);
    let alpha = f32x4_extract_lane::<3>(mixed);
    if alpha < HALF_BYTE {
        return 0;
    }
    let color = f32x4_div(mixed, f32x4_splat(alpha));
    packed(f32x4_replace_lane::<3>(color, alpha * MAX_CHANNEL))
}

pub fn premultiplied(color: u32) -> v128 {
    let alpha = (color >> 24) as f32 / MAX_CHANNEL;
    f32x4_replace_lane::<3>(f32x4_mul(channels(color), f32x4_splat(alpha)), alpha)
}
