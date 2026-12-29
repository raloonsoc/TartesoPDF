#![no_std]

mod band;
mod cells;
mod crowded;
mod edges;
mod float;
mod groups;
mod layout;
mod rows;
mod runs;
mod sampled;
mod sort;
mod stripes;
mod table;

use layout::{Capacity, Layout};
use rows::{NO_ROW, Rows};
use runs::{Runs, Tail};
use stripes::Stripes;

static mut LAYOUT: Option<Layout> = None;
static mut ROWS: Option<Rows> = None;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    safe fn charge(units: i32);
}

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

fn layout() -> &'static mut Option<Layout> {
    let place = &raw mut LAYOUT;
    unsafe { &mut *place }
}

fn current() -> &'static mut Option<Rows> {
    let place = &raw mut ROWS;
    unsafe { &mut *place }
}

#[unsafe(no_mangle)]
pub extern "C" fn bytes_needed(edges: usize, active: usize, width: usize, height: usize) -> f64 {
    let capacity = Capacity {
        edges,
        active,
        width,
        height,
    };
    Layout::new(capacity).end as f64
}

#[unsafe(no_mangle)]
pub extern "C" fn arrange(edges: usize, active: usize, width: usize, height: usize) {
    let capacity = Capacity {
        edges,
        active,
        width,
        height,
    };
    *current() = None;
    layout().insert(Layout::new(capacity)).clear();
}

#[unsafe(no_mangle)]
pub extern "C" fn edges_address() -> usize {
    layout().map_or(0, |layout| layout.bands.edges.x0.address())
}

#[unsafe(no_mangle)]
pub extern "C" fn cells_address() -> usize {
    layout().map_or(0, |layout| layout.bands.cells.area.address())
}

#[unsafe(no_mangle)]
pub extern "C" fn count_visible(
    count: usize,
    width: i32,
    height: i32,
    row_start: i32,
    row_end: i32,
) -> i32 {
    layout().map_or(0, |layout| {
        let edges = &layout.bands.edges;
        edges.count_visible(count, width, row_start.max(0), row_end.min(height))
    })
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn begin(
    count: usize,
    width: i32,
    height: i32,
    even_odd: i32,
    row_start: i32,
    row_end: i32,
    stripe_index: i32,
    stripe_count: i32,
    stripe_offset: i32,
) -> i32 {
    *current() = None;
    let Some(Layout {
        mut bands, tables, ..
    }) = *layout()
    else {
        return 0;
    };
    bands.even_odd = even_odd != 0;
    bands.cells.width = width;
    let Some(mut bounds) = bands.edges.bounds(count, width, height) else {
        return 0;
    };
    bounds.rows.first = bounds.rows.first.max(row_start);
    bounds.rows.end = bounds.rows.end.min(row_end);
    if bounds.rows.end <= bounds.rows.first {
        return 0;
    }
    let rows = current().insert(Rows {
        tables,
        bands,
        bounds,
        stripes: Stripes {
            index: stripe_index,
            count: stripe_count,
            offset: stripe_offset,
        },
        row: 0,
        alive: 0,
    });
    rows.index(count, height);
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn next_row() -> i32 {
    current().as_mut().map_or(NO_ROW, Rows::advance)
}

#[unsafe(no_mangle)]
pub extern "C" fn runs_address() -> usize {
    layout().map_or(0, |layout| layout.runs.words.address())
}

#[unsafe(no_mangle)]
pub extern "C" fn next_runs() -> usize {
    let (Some(layout), Some(rows)) = (layout().as_ref(), current().as_mut()) else {
        return 0;
    };
    let cells = &rows.bands.cells;
    let room = Runs::capacity(cells.width as usize) - Runs::row_words(cells.width as usize);
    let mut tail = Tail::new();
    while tail.used <= room {
        let row = rows.advance();
        if row == NO_ROW {
            break;
        }
        let cells = &rows.bands.cells;
        layout.runs.write_row(&mut tail, row, cells, &rows.bounds);
    }
    tail.used
}

#[unsafe(no_mangle)]
pub extern "C" fn min_column() -> i32 {
    current().as_ref().map_or(0, |rows| rows.bounds.min_column)
}

#[unsafe(no_mangle)]
pub extern "C" fn max_column() -> i32 {
    current().as_ref().map_or(0, |rows| rows.bounds.max_column)
}
