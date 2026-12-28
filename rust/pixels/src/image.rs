use crate::blend::Ink;
use crate::layout::{self, ImageLines, SOURCE_PADDING};
use crate::mix::{self, NORMAL, unit};
use core::arch::wasm32::*;

const STENCIL: usize = 1;
const TRANSLUCENT: usize = 4;
const MAX_CHANNEL: f32 = 255.0;

#[repr(C)]
pub struct Span {
    first: u32,
    last: u32,
    leading: f32,
    trailing: f32,
    scale: f32,
    coverage: f32,
}

pub struct Line {
    pub mode: u32,
    pub start: usize,
    pub step: usize,
    pub coverage: f32,
    pub opacity: f32,
    pub masked: bool,
}

pub fn resample(lines: &mut ImageLines, channels: usize, slot: usize) {
    let source = lines.source;
    for (span, output) in lines.spans.iter().zip(lines.slots[slot].iter_mut()) {
        if span.coverage <= 0.0 {
            continue;
        }
        let from = span.first as usize * channels;
        let to = span.last as usize * channels;
        assert!(from <= to && to + SOURCE_PADDING <= source.len());
        *output = if channels == STENCIL {
            stencil_mean(source, from, to, span)
        } else {
            color_mean(source, from, to, channels, span)
        };
    }
}

fn stencil_mean(source: &[u8], from: usize, to: usize, span: &Span) -> v128 {
    let middle: u32 = source[(from + 1).min(to)..to]
        .iter()
        .map(|&value| u32::from(value))
        .sum();
    let edges = f32::from(source[from]) * span.leading + f32::from(source[to]) * span.trailing;
    let alpha = (middle as f32 + edges) * span.scale / MAX_CHANNEL;
    f32x4_replace_lane::<3>(f32x4_splat(0.0), alpha)
}

fn color_mean(source: &[u8], from: usize, to: usize, channels: usize, span: &Span) -> v128 {
    let mut sum = f32x4_mul(
        f32x4_convert_u32x4(pixel_at(source, from)),
        f32x4_splat(span.leading),
    );
    if to > from {
        let mut middle = u32x4_splat(0);
        let mut offset = from + channels;
        while offset < to {
            middle = u32x4_add(middle, pixel_at(source, offset));
            offset += channels;
        }
        let trailing = f32x4_mul(
            f32x4_convert_u32x4(pixel_at(source, to)),
            f32x4_splat(span.trailing),
        );
        sum = f32x4_add(f32x4_add(f32x4_convert_u32x4(middle), sum), trailing);
    }
    let mean = f32x4_mul(sum, f32x4_splat(span.scale));
    if channels == TRANSLUCENT {
        f32x4_mul(mean, f32x4(1.0, 1.0, 1.0, 1.0 / MAX_CHANNEL))
    } else {
        f32x4_replace_lane::<3>(mean, 1.0)
    }
}

fn pixel_at(source: &[u8], offset: usize) -> v128 {
    debug_assert!(offset + SOURCE_PADDING <= source.len());
    let bytes = unsafe { v128_load32_zero(source.as_ptr().add(offset).cast()) };
    u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(bytes))
}

pub fn accumulate(lines: &mut ImageLines, slot: usize, weight: f32, begins: bool) {
    let weight = f32x4_splat(weight);
    for (total, &value) in lines.total.iter_mut().zip(lines.slots[slot].iter()) {
        let weighted = f32x4_mul(value, weight);
        *total = if begins {
            weighted
        } else {
            f32x4_add(*total, weighted)
        };
    }
}

pub fn blend(lines: &ImageLines, surface: &mut [u32], channels: usize, line: &Line, color: u32) {
    let flat = Ink::new(color, line.opacity);
    for (index, (span, &total)) in lines.spans.iter().zip(lines.total.iter()).enumerate() {
        let mut coverage = span.coverage * line.coverage;
        if line.masked {
            coverage *= lines.weights[index];
        }
        let alpha = f32x4_extract_lane::<3>(total);
        coverage *= alpha;
        if coverage <= layout::MIN_COVERAGE {
            continue;
        }
        let pixel = &mut surface[line.start + index * line.step];
        if line.mode != NORMAL {
            let source = match channels {
                STENCIL => unit(color),
                TRANSLUCENT => f32x4_div(total, f32x4_splat(alpha * MAX_CHANNEL)),
                _ => f32x4_div(total, f32x4_splat(MAX_CHANNEL)),
            };
            *pixel = mix::over(*pixel, source, coverage * line.opacity, line.mode);
            continue;
        }
        *pixel = match channels {
            STENCIL => flat.over(*pixel, coverage),
            TRANSLUCENT => {
                let color = f32x4_div(total, f32x4_splat(alpha));
                Ink::sampled(color, line.opacity).over(*pixel, coverage)
            }
            _ => Ink::sampled(total, line.opacity).over(*pixel, coverage),
        };
    }
}
