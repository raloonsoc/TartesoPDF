use crate::layout;
use crate::stripes::Stripes;
use core::arch::wasm32::*;

const LANES: usize = 4;
const OPAQUE: u32 = 0xff00_0000;
const MAX_CHANNEL: f64 = 255.0;

pub fn compose(width: usize, height: usize, color: u32, stripes: &Stripes) {
    let paper = color | OPAQUE;
    let surface = layout::surface(width * height);
    for (row, line) in surface.chunks_exact_mut(width).enumerate() {
        if !stripes.paints(row as i32) {
            continue;
        }
        let (blocks, rest) = line.as_chunks_mut::<LANES>();
        for block in blocks {
            let pixels = unsafe { v128_load(block.as_ptr().cast()) };
            let alpha = v128_and(pixels, u32x4_splat(OPAQUE));
            if !v128_any_true(alpha) {
                unsafe { v128_store(block.as_mut_ptr().cast(), u32x4_splat(paper)) };
            } else if !u32x4_all_true(u32x4_eq(alpha, u32x4_splat(OPAQUE))) {
                compose_pixels(block, paper);
            }
        }
        compose_pixels(rest, paper);
    }
}

#[inline(never)]
fn compose_pixels(pixels: &mut [u32], paper: u32) {
    for pixel in pixels {
        *pixel = over_paper(*pixel, paper);
    }
}

#[inline(always)]
fn over_paper(pixel: u32, paper: u32) -> u32 {
    match pixel >> 24 {
        0 => paper,
        255 => pixel,
        alpha => {
            let alpha = f64::from(alpha) / MAX_CHANNEL;
            let channel = |shift: u32| {
                let ink = f64::from(pixel >> shift & 0xff);
                let below = f64::from(paper >> shift & 0xff);
                ((ink * alpha + below * (1.0 - alpha) + 0.5) as u32) << shift
            };
            channel(0) | channel(8) | channel(16) | OPAQUE
        }
    }
}
