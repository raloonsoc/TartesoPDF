#![no_std]

mod canvas;
mod float;
mod layout;
mod stripes;
mod triangle;

use canvas::{Canvas, Vertices};
use layout::Shape;
use stripes::Stripes;
use triangle::Window;

static mut CANVAS: Option<Canvas> = None;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

fn canvas() -> &'static mut Option<Canvas> {
    let place = &raw mut CANVAS;
    unsafe { &mut *place }
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn arrange(
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    components: usize,
    patched: i32,
    vertex_count: usize,
    stripe_index: i32,
    stripe_count: i32,
    stripe_offset: i32,
) -> f64 {
    let shape = Shape {
        window: Window {
            left,
            top,
            right,
            bottom,
        },
        components,
        patched: patched != 0,
        vertex_count,
    };
    let stripes = Stripes {
        index: stripe_index,
        count: stripe_count,
        offset: stripe_offset,
    };
    canvas().insert(Canvas::new(shape, stripes)).layout.end as f64
}

macro_rules! addresses {
    ($($name:ident => $table:ident),+ $(,)?) => {
        $(
            #[unsafe(no_mangle)]
            pub extern "C" fn $name() -> usize {
                canvas().as_ref().map_or(0, |canvas| canvas.layout.$table.address())
            }
        )+
    };
}

addresses![
    vertices_address => vertices,
    corners_address => corners,
    values_address => values,
    owners_address => owners,
];

macro_rules! painted_sides {
    ($($name:ident => $side:ident),+ $(,)?) => {
        $(
            #[unsafe(no_mangle)]
            pub extern "C" fn $name() -> i32 {
                canvas().as_ref().map_or(0, |canvas| canvas.painted.$side)
            }
        )+
    };
}

painted_sides![
    painted_left => left,
    painted_top => top,
    painted_right => right,
    painted_bottom => bottom,
];

#[unsafe(no_mangle)]
pub extern "C" fn begin_patch() {
    if let Some(canvas) = canvas() {
        canvas.begin_patch();
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn draw(a: usize, b: usize, c: usize) {
    if let Some(canvas) = canvas() {
        canvas.draw(Vertices { a, b, c });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn draw_strip(above: usize, below: usize, cells: usize) {
    if let Some(canvas) = canvas() {
        canvas.draw_strip(above, below, cells);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn flush() {
    if let Some(canvas) = canvas() {
        canvas.flush();
    }
}
