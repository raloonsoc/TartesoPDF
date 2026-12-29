#![no_std]

mod apart;
mod area;
mod blend;
mod contours;
mod covered;
mod direct;
mod float;
mod footprint;
mod image;
mod layout;
mod luminance;
mod mix;
mod outline;
mod paper;
mod phases;
mod row;
mod runs;
mod speck;
mod stripes;
mod tiny;
mod window;

use blend::{Ink, Target};
use contours::Contours;
use covered::{Across, Down, Planes};
use footprint::{Source, Step};
use image::Line;
use mix::Sources;
use outline::{Matrix, Point};
use speck::{Corners, Measure, Speck};
use stripes::Stripes;

const REJECTED: i32 = -1;
const UNSUITABLE: i32 = 0;
const MEASURED: i32 = 1;
const TOO_LARGE: i32 = 2;
const SPECK_COORDINATES: usize = 6;
const CELLS_PER_WORK_UNIT: usize = 16;
const COLOR_BYTES: usize = 4;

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
    let Some(bounds) = outline::place(points, &matrix) else {
        return REJECTED;
    };
    let cells = layout::cells(bounds.cells);
    area::clear(cells);
    let Some(segments) = outline::accumulate(verbs, points, &bounds, cells) else {
        return REJECTED;
    };
    area::integrate(cells, bounds.stride);
    let target = Target {
        width: surface_width,
        height: surface_height,
        left,
        top,
        right,
        bottom,
        stripes: Stripes {
            index: stripe_index,
            count: stripe_count,
            offset: stripe_offset,
        },
        masked: masked != 0,
    };
    blend::paint(&target, cells, &bounds, &Ink::new(color, opacity));
    (segments + bounds.rows + cells.len() / CELLS_PER_WORK_UNIT) as i32
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn paint_tiny(
    vertices: usize,
    known_convex: i32,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    color: u32,
    opacity: f64,
    width: usize,
    height: usize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    stripe_index: i32,
    stripe_count: i32,
    stripe_offset: i32,
    masked: i32,
) -> i32 {
    let shape = tiny::Shape {
        vertices,
        known_convex: known_convex != 0,
    };
    let target = Target {
        width,
        height,
        left,
        top,
        right,
        bottom,
        stripes: Stripes {
            index: stripe_index,
            count: stripe_count,
            offset: stripe_offset,
        },
        masked: masked != 0,
    };
    let matrix = Matrix { a, b, c, d, e, f };
    i32::from(tiny::paint(shape, &matrix, &target, color, opacity))
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn measure_speck(
    verb_count: usize,
    coordinate_count: usize,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
) -> i32 {
    let (e, f) = (0.0, 0.0);
    let measured = speck::measure(
        layout::verbs(verb_count),
        layout::points(coordinate_count),
        layout::speck_scratch(),
        &Matrix { a, b, c, d, e, f },
    );
    match measured {
        Measure::Unsuitable => UNSUITABLE,
        Measure::TooLarge => TOO_LARGE,
        Measure::Measured(speck) => {
            let result = layout::points(SPECK_COORDINATES);
            result[0] = speck.corners.min;
            result[1] = speck.corners.max;
            result[2] = Point {
                x: speck.area,
                y: 0.0,
            };
            MEASURED
        }
    }
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn paint_speck(
    min_x: f64,
    min_y: f64,
    max_x: f64,
    max_y: f64,
    area: f64,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
    color: u32,
    opacity: f64,
    width: usize,
    height: usize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    stripe_index: i32,
    stripe_count: i32,
    stripe_offset: i32,
    masked: i32,
) -> i32 {
    let speck = Speck {
        area,
        corners: Corners {
            min: Point { x: min_x, y: min_y },
            max: Point { x: max_x, y: max_y },
        },
    };
    let target = Target {
        width,
        height,
        left,
        top,
        right,
        bottom,
        stripes: Stripes {
            index: stripe_index,
            count: stripe_count,
            offset: stripe_offset,
        },
        masked: masked != 0,
    };
    let matrix = Matrix { a, b, c, d, e, f };
    i32::from(speck::paint(&speck, &matrix, &target, color, opacity))
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn prove_simple(
    verb_count: usize,
    coordinate_count: usize,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
    f: f64,
) -> i32 {
    if verb_count > layout::MAX_VERBS || coordinate_count > layout::MAX_COORDINATES {
        return 0;
    }
    let verbs = layout::verbs(verb_count);
    let points = layout::points(coordinate_count);
    let matrix = Matrix { a, b, c, d, e, f };
    let mut contours = Contours::new();
    if outline::transform(points, &matrix).is_none() {
        return 0;
    }
    let traced = outline::trace(verbs, points, outline::ORIGIN, &mut contours);
    i32::from(traced.is_some() && contours.are_simple())
}

#[unsafe(no_mangle)]
pub extern "C" fn paper(
    width: usize,
    height: usize,
    color: u32,
    stripe_index: i32,
    stripe_count: i32,
    stripe_offset: i32,
) {
    let stripes = Stripes {
        index: stripe_index,
        count: stripe_count,
        offset: stripe_offset,
    };
    paper::compose(width, height, color, &stripes);
}

#[unsafe(no_mangle)]
pub extern "C" fn resample(count: usize, source_bytes: usize, channels: usize, slot: usize) {
    image::resample(
        &mut layout::image_lines(count, source_bytes),
        channels,
        slot,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn unpack(count: usize, source_bytes: usize, row: usize) {
    let lines = layout::image_lines(count, source_bytes);
    direct::unpack(&lines.source[..source_bytes], layout::ring_row(count, row));
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn direct(
    count: usize,
    surface_pixels: usize,
    start: usize,
    step: usize,
    coverage: f32,
    masked: i32,
    first: usize,
    rows: usize,
    upper: f32,
    middle: f32,
    lower: f32,
) {
    direct::draw(
        &layout::direct_lines(count, first, rows, [upper, middle, lower]),
        layout::surface(surface_pixels),
        &direct::Placement {
            start,
            step,
            coverage,
            masked: masked != 0,
        },
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn accumulate(count: usize, slot: usize, weight: f32, begins: i32) {
    image::accumulate(
        &mut layout::image_lines(count, 0),
        slot,
        weight,
        begins != 0,
    );
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn blend(
    count: usize,
    channels: usize,
    surface_pixels: usize,
    start: usize,
    step: usize,
    coverage: f32,
    opacity: f32,
    masked: i32,
    color: u32,
    mode: u32,
) {
    let line = Line {
        mode,
        start,
        step,
        coverage,
        opacity,
        masked: masked != 0,
    };
    image::blend(
        &layout::image_lines(count, 0),
        layout::surface(surface_pixels),
        channels,
        &line,
        color,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn blend_colors(
    capacity: usize,
    count: usize,
    surface_pixels: usize,
    start: usize,
    opacity: f32,
    mode: u32,
) {
    let lines = layout::image_lines(capacity, 0);
    let target = &mut layout::surface(surface_pixels)[start..start + count];
    row::blend_colors(target, lines.total, lines.weights, opacity, mode);
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn paint_runs(
    words: usize,
    color: u32,
    opacity: f32,
    width: usize,
    height: usize,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    masked: i32,
) {
    let target = Target {
        width,
        height,
        left: left.max(0),
        top: top.max(0),
        right: right.min(width as i32),
        bottom: bottom.min(height as i32),
        stripes: Stripes {
            index: 0,
            count: 1,
            offset: 0,
        },
        masked: masked != 0,
    };
    runs::paint(&target, layout::cells(words), color, opacity);
}

#[unsafe(no_mangle)]
pub extern "C" fn tint(count: usize, surface_pixels: usize, start: usize, color: u32) {
    let target = &mut layout::surface(surface_pixels)[start..start + count];
    blend::tint(target, layout::mask(count), &Ink::new(color, 1.0));
}

#[unsafe(no_mangle)]
pub extern "C" fn measure_mask(pixels: usize, alpha: i32) {
    let surface = layout::surface(pixels);
    if alpha != 0 {
        luminance::measure_alphas(surface);
    } else {
        luminance::measure_colors(surface);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn blend_bytes(
    capacity: usize,
    count: usize,
    surface_pixels: usize,
    start: usize,
    opacity: f32,
    masked: i32,
) {
    let lines = layout::image_lines(capacity, capacity * COLOR_BYTES);
    let target = &mut layout::surface(surface_pixels)[start..start + count];
    row::blend_bytes(
        target,
        lines.colors(capacity),
        (masked != 0).then_some(&*lines.weights),
        opacity,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn merge_bytes(
    count: usize,
    surface_pixels: usize,
    start: usize,
    opacity: f32,
    masked: i32,
) {
    let lines = layout::image_lines(count, count * COLOR_BYTES);
    let target = &mut layout::surface(surface_pixels)[start..start + count];
    row::merge_bytes(
        target,
        lines.colors(count),
        (masked != 0).then_some(&*lines.weights),
        opacity,
    );
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn mix_bytes(
    capacity: usize,
    count: usize,
    surface_pixels: usize,
    start: usize,
    mode: u32,
    opacity: f32,
    masked: i32,
    shaped: i32,
) {
    let shaped = shaped != 0;
    let bytes = COLOR_BYTES + usize::from(shaped);
    let lines = layout::image_lines(capacity, capacity * bytes);
    let sources = Sources {
        colors: lines.colors(capacity),
        shapes: shaped.then(|| lines.shapes(capacity)),
        weights: (masked != 0).then_some(&*lines.weights),
    };
    let target = &mut layout::surface(surface_pixels)[start..start + count];
    mix::mix_bytes(target, &sources, mode, opacity);
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn average(
    capacity: usize,
    count: usize,
    width: usize,
    height: usize,
    channels: usize,
    left: f64,
    top: f64,
    right: f64,
    bottom: f64,
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    u: f64,
    v: f64,
    color: u32,
) {
    let source = Source {
        bytes: layout::surface_bytes(width * height * channels),
        width,
        height,
        channels,
        left,
        top,
        right,
        bottom,
    };
    let lines = layout::image_lines(capacity, 0);
    footprint::average(
        &mut lines.total[..count],
        &mut lines.weights[..count],
        &source,
        &Step { a, b, c, d },
        u,
        v,
        color,
    );
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn cover(
    capacity: usize,
    count: usize,
    channels: usize,
    color_bytes: usize,
    coverage: usize,
    coverage_bytes: usize,
    starts: usize,
    pieces: usize,
    piece_count: usize,
    weights: usize,
    rows: usize,
    row_count: usize,
    row_weight: f32,
    color: u32,
) {
    let lines = layout::image_lines(capacity, 0);
    let planes = Planes {
        colors: layout::surface_bytes(color_bytes),
        coverage: layout::table(coverage, coverage_bytes),
        channels,
    };
    let across = Across {
        starts: layout::table(starts, count + 1),
        pieces: layout::table(pieces, piece_count),
        weights: layout::table(weights, count),
    };
    let down = Down {
        pieces: layout::table(rows, row_count),
        weight: row_weight,
    };
    covered::sample(
        layout::channels_of(&mut lines.total[..count]),
        &mut lines.weights[..count],
        &planes,
        &across,
        &down,
        color,
    );
}
