use crate::blend::{FULL_COVERAGE, Ink, OPAQUE, channels, packed};
use crate::layout::MIN_COVERAGE;
use crate::mix::{self, NORMAL};
use core::arch::wasm32::*;

pub const MAX_CHANNEL: f32 = 255.0;
const PAIR: usize = 2;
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

#[inline(never)]
pub fn blend_bytes(target: &mut [u32], colors: &[u32], weights: Option<&[f32]>, opacity: f32) {
    let count = target.len().min(colors.len());
    let mut index = 0;
    loop {
        index = next_ink(&colors[..count], index);
        if index >= count {
            return;
        }
        let color = colors[index];
        let weight = weights.map_or(1.0, |weights| weights[index]);
        let coverage = weight * (color >> 24) as f32 / MAX_CHANNEL;
        if coverage > MIN_COVERAGE {
            let pixel = &mut target[index];
            let alpha = coverage * opacity;
            *pixel = if alpha >= FULL_COVERAGE {
                color | OPAQUE
            } else if *pixel >= OPAQUE {
                mixed(*pixel, color, alpha)
            } else {
                blended(*pixel, color, coverage, opacity)
            };
        }
        index += 1;
    }
}

#[inline(never)]
pub fn merge_bytes(target: &mut [u32], layer: &[u32], weights: Option<&[f32]>, opacity: f32) {
    let count = target.len().min(layer.len());
    let mut index = 0;
    loop {
        index = next_change(&target[..count], &layer[..count], index);
        if index >= count {
            return;
        }
        let color = layer[index];
        let factor = weights.map_or(1.0, |weights| weights[index]) * opacity;
        if factor > 0.0 {
            let pixel = &mut target[index];
            *pixel = if color < OPAQUE || *pixel < OPAQUE {
                merged(*pixel, color, factor)
            } else if factor >= FULL_WEIGHT {
                color
            } else {
                mixed(*pixel, color, factor)
            };
        }
        index += 1;
    }
}

#[inline(always)]
fn next_ink(colors: &[u32], from: usize) -> usize {
    let mut index = from;
    while let Some([first, second]) = colors.get(index..index + PAIR) {
        if first >> 24 != 0 {
            return index;
        }
        if second >> 24 != 0 {
            return index + 1;
        }
        index += PAIR;
    }
    while index < colors.len() && colors[index] >> 24 == 0 {
        index += 1;
    }
    index
}

#[inline(always)]
fn next_change(target: &[u32], layer: &[u32], from: usize) -> usize {
    let mut index = from;
    while index < layer.len() && target[index] == layer[index] {
        index += 1;
    }
    index
}

#[inline(always)]
fn mixed(backdrop: u32, color: u32, alpha: f32) -> u32 {
    let channel = |shift: u32| {
        let below = ((backdrop >> shift) & 0xff) as f32;
        let above = ((color >> shift) & 0xff) as f32;
        ((below + (above - below) * alpha + 0.5) as u32) << shift
    };
    channel(0) | channel(8) | channel(16) | OPAQUE
}

#[inline(never)]
fn blended(backdrop: u32, color: u32, coverage: f32, opacity: f32) -> u32 {
    Ink::new(color & !OPAQUE, opacity).over(backdrop, coverage)
}

#[inline(never)]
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
