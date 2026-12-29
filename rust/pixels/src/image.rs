use crate::blend::{FULL_COVERAGE, Ink, OPAQUE as OPAQUE_ALPHA};
use crate::layout::{self, ImageLines, channels_of};
use crate::mix::{self, NORMAL, unit};
use core::arch::wasm32::*;
use core::ops::Range;
use core::slice;

const STENCIL: usize = 1;
const OPAQUE: usize = 3;
const TRANSLUCENT: usize = 4;
const FIELD: u64 = (1 << 21) - 1;
const SECOND_FIELD: u32 = 21;
const THIRD_FIELD: u32 = 42;
const MAX_PACKED_PIXELS: usize = 1 << 13;
const MAX_CHANNEL: f32 = 255.0;

#[repr(C)]
pub struct Span {
    pub first: u32,
    pub last: u32,
    pub leading: f32,
    pub trailing: f32,
    pub scale: f32,
    pub coverage: f32,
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
    let outputs = channels_of(lines.slots[slot]);
    match channels {
        STENCIL => average_stencil(lines.spans, outputs, lines.source),
        TRANSLUCENT => average_colors::<TRANSLUCENT>(lines.spans, outputs, lines.source),
        _ => average_colors::<OPAQUE>(lines.spans, outputs, lines.source),
    }
}

#[inline(never)]
fn average_stencil(spans: &[Span], outputs: &mut [[f32; 4]], source: &[u8]) {
    for (span, output) in spans.iter().zip(outputs) {
        if span.coverage <= 0.0 {
            continue;
        }
        let (from, to) = (span.first as usize, span.last as usize);
        let middle: u32 = source[(from + 1).min(to)..to]
            .iter()
            .map(|&value| u32::from(value))
            .sum();
        let edges = f32::from(source[from]) * span.leading + f32::from(source[to]) * span.trailing;
        output[0] = 0.0;
        output[1] = 0.0;
        output[2] = 0.0;
        output[3] = (middle as f32 + edges) * span.scale / MAX_CHANNEL;
    }
}

#[inline(never)]
fn average_colors<const CHANNELS: usize>(spans: &[Span], outputs: &mut [[f32; 4]], source: &[u8]) {
    for (span, output) in spans.iter().zip(outputs) {
        if span.coverage <= 0.0 {
            continue;
        }
        let from = span.first as usize * CHANNELS;
        let to = span.last as usize * CHANNELS;
        let first = &source[from..from + CHANNELS];
        let last = &source[to..to + CHANNELS];
        let middle = if to > from + CHANNELS {
            sum_pixels::<CHANNELS>(&source[from + CHANNELS..to])
        } else {
            [0; 4]
        };
        for channel in 0..CHANNELS {
            let mut sum = f32::from(first[channel]) * span.leading;
            if to > from {
                sum += middle[channel] as f32;
                sum += f32::from(last[channel]) * span.trailing;
            }
            output[channel] = sum * span.scale;
        }
        output[3] = if CHANNELS == TRANSLUCENT {
            output[3] * (1.0 / MAX_CHANNEL)
        } else {
            1.0
        };
    }
}

#[inline(always)]
fn sum_pixels<const CHANNELS: usize>(pixels: &[u8]) -> [u32; 4] {
    let mut sums = [0; 4];
    for pixels in pixels.chunks(MAX_PACKED_PIXELS * CHANNELS) {
        let (mut packed, mut alpha) = (0, 0);
        for pixel in pixels.as_chunks::<CHANNELS>().0 {
            packed += u64::from(pixel[0])
                | u64::from(pixel[1]) << SECOND_FIELD
                | u64::from(pixel[2]) << THIRD_FIELD;
            if CHANNELS == TRANSLUCENT {
                alpha += u32::from(pixel[3]);
            }
        }
        sums[0] += (packed & FIELD) as u32;
        sums[1] += (packed >> SECOND_FIELD & FIELD) as u32;
        sums[2] += (packed >> THIRD_FIELD) as u32;
        sums[3] += alpha;
    }
    sums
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

#[inline(never)]
fn replace(lines: &ImageLines, surface: &mut [u32], line: &Line) -> Range<usize> {
    let covers = |span: &Span| span.coverage * line.coverage >= FULL_COVERAGE;
    let first = lines.spans.iter().take_while(|span| !covers(span)).count();
    let pixels = surface[line.start..].iter_mut().step_by(line.step);
    let cells = lines.spans.iter().zip(totals(lines)).zip(pixels);
    let mut end = first;
    for ((span, total), pixel) in cells.skip(first) {
        if !covers(span) {
            break;
        }
        let byte = |value: f32| (value + 0.5) as u32;
        *pixel = byte(total[0]) | byte(total[1]) << 8 | byte(total[2]) << 16 | OPAQUE_ALPHA;
        end += 1;
    }
    first..end
}

fn totals(lines: &ImageLines) -> &[[f32; 4]] {
    unsafe { slice::from_raw_parts(lines.total.as_ptr().cast(), lines.total.len()) }
}

pub fn blend(lines: &ImageLines, surface: &mut [u32], channels: usize, line: &Line, color: u32) {
    let replaces = channels == OPAQUE
        && line.mode == NORMAL
        && line.opacity >= 1.0
        && !line.masked
        && line.coverage >= FULL_COVERAGE;
    let replaced = if replaces {
        replace(lines, surface, line)
    } else {
        0..0
    };
    blend_cells(lines, surface, channels, line, color, 0..replaced.start);
    blend_cells(
        lines,
        surface,
        channels,
        line,
        color,
        replaced.end..lines.spans.len(),
    );
}

fn blend_cells(
    lines: &ImageLines,
    surface: &mut [u32],
    channels: usize,
    line: &Line,
    color: u32,
    cells: Range<usize>,
) {
    let flat = Ink::new(color, line.opacity);
    for index in cells {
        let (span, total) = (&lines.spans[index], lines.total[index]);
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
