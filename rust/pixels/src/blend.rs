use crate::layout::{self, MIN_COVERAGE};
use crate::outline::Bounds;
use crate::stripes::Stripes;
use core::arch::wasm32::*;

const FULL_COVERAGE: f32 = 1.0 - 1e-4;
const OPAQUE: u32 = 0xff00_0000;
const MAX_CHANNEL: f32 = 255.0;
const LANES: usize = 4;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    safe fn mask(left: i32, top: i32, right: i32, bottom: i32);
}

pub struct Target {
    pub width: usize,
    pub height: usize,
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
    pub stripes: Stripes,
    pub masked: bool,
}

pub struct Ink {
    color: u32,
    channels: v128,
    opacity: f32,
}

impl Ink {
    pub fn new(color: u32, opacity: f32) -> Self {
        Self {
            color,
            channels: channels(color | OPAQUE),
            opacity,
        }
    }

    pub fn sampled(values: v128, opacity: f32) -> Self {
        let channels = f32x4_replace_lane::<3>(values, MAX_CHANNEL);
        Self {
            color: packed(channels) & !OPAQUE,
            channels,
            opacity,
        }
    }

    fn cover(&self, pixel: &mut u32, coverage: f32) {
        if coverage > MIN_COVERAGE {
            *pixel = self.over(*pixel, coverage);
        }
    }

    pub fn paint(&self, pixels: &mut [u32], coverages: &[f32]) {
        let (blocks, rest) = pixels.as_chunks_mut::<LANES>();
        let (cells, last) = coverages.as_chunks::<LANES>();
        for (block, cells) in blocks.iter_mut().zip(cells) {
            let coverage = unsafe { v128_load(cells.as_ptr().cast()) };
            if !v128_any_true(f32x4_gt(coverage, f32x4_splat(MIN_COVERAGE))) {
                continue;
            }
            if self.opacity >= 1.0 && u32x4_all_true(f32x4_ge(coverage, f32x4_splat(FULL_COVERAGE)))
            {
                block.fill(self.color | OPAQUE);
                continue;
            }
            for (pixel, coverage) in block.iter_mut().zip(cells) {
                self.cover(pixel, *coverage);
            }
        }
        for (pixel, coverage) in rest.iter_mut().zip(last) {
            self.cover(pixel, *coverage);
        }
    }

    pub fn over(&self, backdrop: u32, coverage: f32) -> u32 {
        let alpha = coverage * self.opacity;
        if alpha >= FULL_COVERAGE {
            return self.color | OPAQUE;
        }
        match backdrop >> 24 {
            0 => self.color | (((alpha * MAX_CHANNEL + 0.5) as u32) << 24),
            255 => {
                let below = channels(backdrop);
                let step = f32x4_mul(f32x4_sub(self.channels, below), f32x4_splat(alpha));
                packed(f32x4_add(below, step))
            }
            below => self.over_translucent(backdrop, below as f32 / MAX_CHANNEL, alpha),
        }
    }

    fn over_translucent(&self, backdrop: u32, below: f32, alpha: f32) -> u32 {
        let kept = below * (1.0 - alpha);
        let total = alpha + kept;
        let weighted = f32x4_add(
            f32x4_mul(self.channels, f32x4_splat(alpha)),
            f32x4_mul(channels(backdrop), f32x4_splat(kept)),
        );
        let color = packed(f32x4_div(weighted, f32x4_splat(total))) & !OPAQUE;
        color | (((total * MAX_CHANNEL + 0.5) as u32) << 24)
    }
}

pub fn channels(color: u32) -> v128 {
    let bytes = u32x4_splat(color);
    f32x4_convert_u32x4(u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(bytes)))
}

pub fn packed(values: v128) -> u32 {
    let rounded = i32x4_trunc_sat_f32x4(f32x4_add(values, f32x4_splat(0.5)));
    let words = i16x8_narrow_i32x4(rounded, rounded);
    u32x4_extract_lane::<0>(u8x16_narrow_i16x8(words, words))
}

pub fn paint(target: &Target, cells: &mut [f32], bounds: &Bounds, ink: &Ink) {
    let left = target.left.max(0).max(bounds.left);
    let right = target
        .right
        .min(target.width as i32)
        .min(bounds.left + bounds.stride as i32);
    let top = target.top.max(0).max(bounds.top);
    let bottom = target
        .bottom
        .min(target.height as i32)
        .min(bounds.top + bounds.rows as i32);
    if left >= right || top >= bottom {
        return;
    }
    let from = (left - bounds.left) as usize;
    let to = (right - bounds.left) as usize;
    let first = (top - bounds.top) as usize;
    let last = (bottom - bounds.top) as usize;
    let visible = &mut cells[first * bounds.stride..last * bounds.stride];
    if target.masked {
        mask(left, top, right, bottom);
        weigh(visible, bounds.stride, from, to);
    }
    let surface = layout::surface(target.width * target.height);
    for (index, line) in visible.chunks_exact(bounds.stride).enumerate() {
        let row = top + index as i32;
        if !target.stripes.paints(row) {
            continue;
        }
        let start = row as usize * target.width + left as usize;
        ink.paint(&mut surface[start..start + to - from], &line[from..to]);
    }
}

fn weigh(visible: &mut [f32], stride: usize, from: usize, to: usize) {
    let width = to - from;
    let weights = layout::mask(visible.len() / stride * width);
    for (line, weights) in visible
        .chunks_exact_mut(stride)
        .zip(weights.chunks_exact(width))
    {
        for (cell, weight) in line[from..to].iter_mut().zip(weights) {
            *cell = cell.min(1.0) * weight;
        }
    }
}
