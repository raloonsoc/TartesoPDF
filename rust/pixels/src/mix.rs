use crate::blend::{channels, packed};
use crate::row::{HALF_BYTE, MAX_CHANNEL, premultiplied};
use core::arch::wasm32::*;

pub const NORMAL: u32 = 0;

pub struct Sources<'a> {
    pub colors: &'a [u32],
    pub shapes: Option<&'a [u8]>,
    pub weights: Option<&'a [f32]>,
}

pub fn mix_bytes(target: &mut [u32], sources: &Sources, mode: u32, opacity: f32) {
    for (index, (pixel, &color)) in target.iter_mut().zip(sources.colors).enumerate() {
        let shape = match sources.shapes {
            Some(shapes) => u32::from(shapes[index]),
            None => color >> 24,
        };
        if shape == 0 {
            continue;
        }
        let weight = sources.weights.map_or(1.0, |weights| weights[index]);
        let shape = shape as f32 / MAX_CHANNEL;
        let alpha = (shape * opacity * weight).min(1.0);
        if alpha <= 0.0 {
            continue;
        }
        let source = if sources.shapes.is_some() {
            recovered(*pixel, color, shape)
        } else {
            unit(color)
        };
        *pixel = over(*pixel, source, alpha, mode);
    }
}

fn recovered(backdrop: u32, layer: u32, shape: f32) -> v128 {
    let kept = f32x4_mul(premultiplied(backdrop), f32x4_splat(1.0 - shape));
    let own = f32x4_sub(premultiplied(layer), kept);
    let color = f32x4_div(own, f32x4_splat(shape * MAX_CHANNEL));
    f32x4_max(f32x4_min(color, f32x4_splat(1.0)), f32x4_splat(0.0))
}

pub fn unit(color: u32) -> v128 {
    f32x4_div(channels(color), f32x4_splat(MAX_CHANNEL))
}

pub fn over(backdrop: u32, source: v128, alpha: f32, mode: u32) -> u32 {
    let below = unit(backdrop);
    let below_alpha = f32x4_extract_lane::<3>(below);
    let total = alpha + below_alpha * (1.0 - alpha);
    if total < HALF_BYTE {
        return 0;
    }
    let mixed = f32x4_mul(mix(below, source, mode), f32x4_splat(alpha * below_alpha));
    let own = f32x4_mul(source, f32x4_splat(alpha * (1.0 - below_alpha)));
    let kept = f32x4_mul(below, f32x4_splat((1.0 - alpha) * below_alpha));
    let sum = f32x4_add(f32x4_add(own, mixed), kept);
    let color = f32x4_mul(sum, f32x4_splat(MAX_CHANNEL / total));
    packed(f32x4_replace_lane::<3>(color, total * MAX_CHANNEL))
}

fn mix(below: v128, above: v128, mode: u32) -> v128 {
    let one = f32x4_splat(1.0);
    match mode {
        1 => f32x4_mul(below, above),
        2 => screen(below, above),
        3 => hard_light(above, below),
        4 => f32x4_min(below, above),
        5 => f32x4_max(below, above),
        6 => {
            let bright = f32x4_min(one, f32x4_div(below, f32x4_sub(one, above)));
            v128_and(bright, f32x4_gt(below, f32x4_splat(0.0)))
        }
        7 => {
            let dark = f32x4_min(one, f32x4_div(f32x4_sub(one, below), above));
            v128_bitselect(one, f32x4_sub(one, dark), f32x4_ge(below, one))
        }
        8 => hard_light(below, above),
        9 => soft_light(below, above),
        10 => f32x4_abs(f32x4_sub(below, above)),
        11 => {
            let product = f32x4_mul(below, above);
            f32x4_sub(f32x4_add(below, above), f32x4_add(product, product))
        }
        _ => above,
    }
}

fn screen(below: v128, above: v128) -> v128 {
    f32x4_sub(f32x4_add(below, above), f32x4_mul(below, above))
}

fn hard_light(below: v128, above: v128) -> v128 {
    let twice = f32x4_add(above, above);
    let light = screen(below, f32x4_sub(twice, f32x4_splat(1.0)));
    v128_bitselect(
        f32x4_mul(below, twice),
        light,
        f32x4_le(above, f32x4_splat(0.5)),
    )
}

fn soft_light(below: v128, above: v128) -> v128 {
    let one = f32x4_splat(1.0);
    let slope = f32x4_sub(f32x4_add(above, above), one);
    let darker = f32x4_mul(below, f32x4_sub(one, below));
    let polynomial = f32x4_sub(f32x4_mul(f32x4_splat(16.0), below), f32x4_splat(12.0));
    let polynomial = f32x4_add(f32x4_mul(polynomial, below), f32x4_splat(4.0));
    let curved = v128_bitselect(
        f32x4_mul(polynomial, below),
        f32x4_sqrt(below),
        f32x4_le(below, f32x4_splat(0.25)),
    );
    let step = v128_bitselect(
        darker,
        f32x4_sub(curved, below),
        f32x4_le(above, f32x4_splat(0.5)),
    );
    f32x4_add(below, f32x4_mul(slope, step))
}
