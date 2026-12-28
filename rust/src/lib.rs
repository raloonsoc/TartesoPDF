#![no_std]

mod area;
mod blend;
mod contours;
mod float;
mod layout;
mod outline;

use blend::{Ink, Target};
use outline::Matrix;

const REJECTED: i32 = -1;
const CELLS_PER_WORK_UNIT: usize = 16;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn fill(
    verb_count: usize,
    coordinate_count: usize,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    color: u32,
    opacity: f32,
    surface_width: usize,
    surface_height: usize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    stripe_index: i32,
    stripe_count: i32,
    stripe_offset: i32,
    masked: i32,
) -> i32 {
    if verb_count > layout::MAX_VERBS || coordinate_count > layout::MAX_COORDINATES {
        return REJECTED;
    }
    let verbs = layout::verbs(verb_count);
    let points = layout::points(coordinate_count);
    let matrix = Matrix { a, b, c, d, e, f };
    let Some(bounds) = outline::bounds(points, &matrix) else {
        return REJECTED;
    };
    let cells = layout::cells(bounds.stride * bounds.rows);
    cells.fill(0.0);
    let Some(segments) = outline::accumulate(verbs, points, &matrix, &bounds, cells) else {
        return REJECTED;
    };
    if !area::integrate(cells, bounds.stride) {
        return REJECTED;
    }
    let target = Target {
        width: surface_width,
        height: surface_height,
        left,
        top,
        right,
        bottom,
        stripe_index,
        stripe_count,
        stripe_offset,
        masked: masked != 0,
    };
    blend::paint(&target, cells, &bounds, &Ink::new(color, opacity));
    (segments + bounds.rows + cells.len() / CELLS_PER_WORK_UNIT) as i32
}
