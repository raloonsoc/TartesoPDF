use crate::blend::channels;
use crate::layout::SOURCE_PADDING;
use crate::phases::{self, PENDING};
use core::arch::wasm32::*;
use core::slice;

const STENCIL: usize = 1;
const TRANSLUCENT: usize = 4;
const MAX_CHANNEL: f32 = 255.0;
const MIN_SHARE: f32 = 1e-6;
const MIN_RUN: f32 = 1.0 / 256.0;

pub struct Source {
    pub bytes: &'static [u8],
    pub width: usize,
    pub height: usize,
    pub channels: usize,
    pub left: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
}

#[derive(Clone, Copy, PartialEq)]
pub struct Step {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
}

pub struct Footprint {
    x: v128,
    y: v128,
    rise: v128,
    slope: v128,
    pub low_x: f64,
    pub high_x: f64,
    pub low_y: f64,
    pub high_y: f64,
    pub area: f32,
}

struct Band {
    height: v128,
    from: v128,
    to: v128,
    inverse_run: v128,
    level: v128,
}

impl Footprint {
    pub fn new(step: &Step) -> Self {
        let &Step { a, b, c, d } = step;
        Self {
            x: f32x4(0.0, a as f32, (a + c) as f32, c as f32),
            y: f32x4(0.0, b as f32, (b + d) as f32, d as f32),
            rise: f32x4(b as f32, d as f32, -b as f32, -d as f32),
            slope: f32x4(slope(a, b), slope(c, d), slope(a, b), slope(c, d)),
            low_x: a.min(0.0) + c.min(0.0),
            high_x: a.max(0.0) + c.max(0.0),
            low_y: b.min(0.0) + d.min(0.0),
            high_y: b.max(0.0) + d.max(0.0),
            area: (a * d - b * c) as f32,
        }
    }

    #[inline(always)]
    pub fn lies_within(&self, source: &Source, u: f64, v: f64) -> bool {
        u + self.low_x >= source.left
            && u + self.high_x <= source.right
            && v + self.low_y >= source.top
            && v + self.high_y <= source.bottom
    }

    pub fn cell_area(&self, u: f64, v: f64, column: usize, row: usize) -> f32 {
        let (left, top) = (column as f32, row as f32);
        let (x, y) = (f32x4_splat(u as f32), f32x4_splat(v as f32));
        self.band(x, y, top, top + 1.0).area(left, left + 1.0).abs()
    }

    fn band(&self, x: v128, y: v128, low: f32, high: f32) -> Band {
        let start = f32x4_add(self.y, y);
        let limit = |value| f32x4_min(f32x4_max(value, f32x4_splat(low)), f32x4_splat(high));
        let first = limit(start);
        let last = limit(f32x4_add(start, self.rise));
        let origin = f32x4_add(self.x, x);
        let from = f32x4_add(origin, f32x4_mul(f32x4_sub(first, start), self.slope));
        let to = f32x4_add(origin, f32x4_mul(f32x4_sub(last, start), self.slope));
        let run = f32x4_sub(from, to);
        Band {
            height: f32x4_sub(last, first),
            from,
            to,
            inverse_run: f32x4_div(f32x4_splat(1.0), run),
            level: f32x4_lt(f32x4_abs(run), f32x4_splat(MIN_RUN)),
        }
    }
}

impl Band {
    fn area(&self, left: f32, right: f32) -> f32 {
        let width = f32x4_splat(right - left);
        let edge = f32x4_splat(right);
        let near = f32x4_sub(edge, self.from);
        let far = f32x4_sub(edge, self.to);
        let sloped = f32x4_mul(
            f32x4_sub(primitive(far, width), primitive(near, width)),
            self.inverse_run,
        );
        let middle = f32x4_mul(f32x4_add(near, far), f32x4_splat(0.5));
        let mean = v128_bitselect(within(middle, width), sloped, self.level);
        lane_sum(f32x4_mul(mean, self.height))
    }
}

fn slope(run: f64, rise: f64) -> f32 {
    if rise == 0.0 {
        0.0
    } else {
        (run / rise) as f32
    }
}

fn within(value: v128, width: v128) -> v128 {
    f32x4_min(f32x4_max(value, f32x4_splat(0.0)), width)
}

fn primitive(value: v128, width: v128) -> v128 {
    let inside = within(value, width);
    f32x4_mul(
        inside,
        f32x4_sub(value, f32x4_mul(inside, f32x4_splat(0.5))),
    )
}

fn lane_sum(values: v128) -> f32 {
    let pairs = f32x4_add(values, i32x4_shuffle::<2, 3, 0, 1>(values, values));
    f32x4_extract_lane::<0>(pairs) + f32x4_extract_lane::<1>(pairs)
}

pub fn average(
    outputs: &mut [v128],
    weights: &mut [f32],
    source: &Source,
    step: &Step,
    u: f64,
    v: f64,
    color: u32,
) {
    phases::average_inside(channels_of(outputs), weights, source, step, u, v);
    let footprint = Footprint::new(step);
    let ink = channels(color);
    for (index, (output, weight)) in outputs.iter_mut().zip(weights).enumerate() {
        if *weight != PENDING {
            continue;
        }
        let distance = index as f64;
        let (u, v) = (u + step.a * distance, v + step.b * distance);
        let (sum, area) = gather(source, &footprint, u, v);
        let coverage = if area > 0.0 && footprint.lies_within(source, u, v) {
            1.0
        } else {
            area / footprint.area.abs()
        };
        if !coverage.is_finite() || coverage <= MIN_SHARE {
            *weight = 0.0;
            continue;
        }
        *weight = coverage.min(1.0);
        *output = finish(f32x4_div(sum, f32x4_splat(area)), source.channels, ink);
    }
}

fn channels_of(lines: &mut [v128]) -> &mut [[f32; 4]] {
    unsafe { slice::from_raw_parts_mut(lines.as_mut_ptr().cast(), lines.len()) }
}

fn gather(source: &Source, footprint: &Footprint, u: f64, v: f64) -> (v128, f32) {
    let mut sum = f32x4_splat(0.0);
    let mut total = 0.0;
    let left = (u + footprint.low_x).max(source.left);
    let right = (u + footprint.high_x).min(source.right);
    let top = (v + footprint.low_y).max(source.top);
    let bottom = (v + footprint.high_y).min(source.bottom);
    if left >= right || top >= bottom {
        return (sum, total);
    }
    let (first_x, first_y) = (left as usize, top as usize);
    let end_x = (right as usize + 1).min(source.width);
    let end_y = (bottom as usize + 1).min(source.height);
    let base_x = nearest_edge(first_x, end_x);
    let base_y = nearest_edge(first_y, end_y);
    let x = f32x4_splat((u - base_x) as f32);
    let y = f32x4_splat((v - base_y) as f32);
    let value_at = |row: usize, column: usize| {
        let offset = (row * source.width + column) * source.channels;
        if source.channels == STENCIL {
            f32x4_splat(f32::from(source.bytes[offset]))
        } else {
            color_at(source.bytes, offset)
        }
    };
    if end_x == first_x + 1 && end_y == first_y + 1 && footprint.lies_within(source, u, v) {
        let area = footprint.area.abs();
        let value = value_at(first_y, first_x);
        return (f32x4_mul(value, f32x4_splat(area)), area);
    }
    let (edge_left, edge_right) = ((left - base_x) as f32, (right - base_x) as f32);
    let (edge_top, edge_bottom) = ((top - base_y) as f32, (bottom - base_y) as f32);
    for row in first_y..end_y {
        let level = (row as f64 - base_y) as f32;
        let band = footprint.band(x, y, level.max(edge_top), (level + 1.0).min(edge_bottom));
        for column in first_x..end_x {
            let cell = (column as f64 - base_x) as f32;
            let (from, to) = (cell.max(edge_left), (cell + 1.0).min(edge_right));
            if from >= to {
                continue;
            }
            let area = band.area(from, to).abs();
            total += area;
            sum = f32x4_add(sum, f32x4_mul(value_at(row, column), f32x4_splat(area)));
        }
    }
    (sum, total)
}

fn nearest_edge(first: usize, end: usize) -> f64 {
    if end == first + 2 {
        (first + 1) as f64
    } else {
        first as f64
    }
}

fn color_at(source: &[u8], offset: usize) -> v128 {
    let bytes = &source[offset..offset + SOURCE_PADDING];
    channels(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
}

fn finish(mean: v128, channels: usize, ink: v128) -> v128 {
    let alpha = f32x4_extract_lane::<3>(mean) / MAX_CHANNEL;
    match channels {
        STENCIL => f32x4_replace_lane::<3>(ink, alpha),
        TRANSLUCENT if alpha <= 0.0 => f32x4_splat(0.0),
        TRANSLUCENT => f32x4_replace_lane::<3>(f32x4_div(mean, f32x4_splat(alpha)), alpha),
        _ => f32x4_replace_lane::<3>(mean, 1.0),
    }
}
