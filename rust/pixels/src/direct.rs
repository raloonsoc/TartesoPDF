use crate::blend::{FULL_COVERAGE, Ink, OPAQUE};
use crate::image::Span;
use crate::layout::{DirectLines, MIN_COVERAGE};
use core::arch::wasm32::f32x4;

const CHANNELS: usize = 3;
const CHANNEL_BITS: u32 = 8;
const MAX_CHANNEL: u32 = 255;
pub const MAX_ROWS: usize = 3;
pub const RING_ROWS: usize = 4;

#[derive(Clone, Copy)]
pub struct Row<'a> {
    pub pixels: &'a [u32],
    pub weight: f32,
}

pub struct Placement {
    pub start: usize,
    pub step: usize,
    pub coverage: f32,
    pub masked: bool,
}

#[inline(never)]
pub fn unpack(source: &[u8], pixels: &mut [u32]) {
    for (&[red, green, blue], pixel) in source.as_chunks::<CHANNELS>().0.iter().zip(pixels) {
        *pixel = u32::from_le_bytes([red, green, blue, 0]) | OPAQUE;
    }
}

pub fn draw(lines: &DirectLines, surface: &mut [u32], placement: &Placement) {
    let wide = lines.spans.iter().any(|span| span.last - span.first > 1);
    match (wide, lines.rows()) {
        (true, rows) => draw_rows::<true>(lines, rows, surface, placement),
        (false, &[row]) => draw_rows::<false>(lines, &[row], surface, placement),
        (false, &[upper, lower]) => draw_rows::<false>(lines, &[upper, lower], surface, placement),
        (false, rows) => draw_rows::<false>(lines, rows, surface, placement),
    }
}

#[inline(always)]
fn draw_rows<const WIDE: bool>(
    lines: &DirectLines,
    rows: &[Row],
    surface: &mut [u32],
    placement: &Placement,
) {
    let pixels = surface[placement.start..]
        .iter_mut()
        .step_by(placement.step);
    for (index, (span, pixel)) in lines.spans.iter().zip(pixels).enumerate() {
        let mut coverage = span.coverage * placement.coverage;
        if placement.masked {
            coverage *= lines.weights[index];
        }
        if coverage <= MIN_COVERAGE {
            continue;
        }
        if coverage < FULL_COVERAGE {
            *pixel = blended(span, rows, *pixel, coverage);
            continue;
        }
        let corner = rows[0].pixels[span.first as usize];
        *pixel = if is_flat::<WIDE>(span, rows, corner) {
            corner
        } else {
            let [red, green, blue] = mixed::<WIDE>(span, rows);
            byte(red) | byte(green) << 8 | byte(blue) << 16 | OPAQUE
        };
    }
}

fn middle_of(span: &Span) -> usize {
    (span.first + (span.last - span.first) / 2) as usize
}

#[inline(always)]
fn is_flat<const WIDE: bool>(span: &Span, rows: &[Row], corner: u32) -> bool {
    let (first, middle, last) = (span.first as usize, middle_of(span), span.last as usize);
    rows.iter().all(|Row { pixels, .. }| {
        pixels[first] == corner && pixels[last] == corner && (!WIDE || pixels[middle] == corner)
    })
}

#[inline(never)]
fn blended(span: &Span, rows: &[Row], backdrop: u32, coverage: f32) -> u32 {
    let [red, green, blue] = mixed::<true>(span, rows);
    Ink::sampled(f32x4(red, green, blue, 1.0), 1.0).over(backdrop, coverage)
}

#[inline(always)]
fn mixed<const WIDE: bool>(span: &Span, rows: &[Row]) -> [f32; CHANNELS] {
    let (first, last) = (span.first as usize, span.last as usize);
    let inner = if last - first == 2 { 1.0 } else { 0.0 };
    let mut totals = [0.0; CHANNELS];
    for row in rows {
        let cells = [
            row.pixels[first],
            row.pixels[middle_of(span)],
            row.pixels[last],
        ];
        for (channel, total) in totals.iter_mut().enumerate() {
            let shift = channel as u32 * CHANNEL_BITS;
            let [first, middle, last] = cells.map(|pixel| (pixel >> shift & MAX_CHANNEL) as f32);
            let mut sum = first * span.leading;
            if WIDE {
                sum += middle * inner;
            }
            sum += last * span.trailing;
            *total += sum * span.scale * row.weight;
        }
    }
    totals
}

fn byte(value: f32) -> u32 {
    (value + 0.5) as u32
}
