use crate::area;
use crate::float::{Rounding, square_root};
use crate::layout::MAX_CELLS;
use core::arch::wasm32::*;

const FLATTEN_TOLERANCE: f64 = 0.1;
const MAX_CURVE_SEGMENTS: f64 = 512.0;
const MAX_POSITION: f64 = 1e6;
const SPARE_COLUMNS: usize = 2;
const LOWEST: v128 = f64x2(f64::NEG_INFINITY, f64::NEG_INFINITY);
const HIGHEST: v128 = f64x2(f64::INFINITY, f64::INFINITY);

const MOVE: u8 = 0;
const LINE: u8 = 1;
const QUADRATIC: u8 = 2;
const CUBIC: u8 = 3;
const CLOSE: u8 = 4;

pub type Point = v128;

pub const ORIGIN: Point = f64x2(0.0, 0.0);

pub trait Pen {
    fn start(&mut self, at: Point);
    fn line(&mut self, to: Point) -> Option<()>;
    fn close(&mut self) -> Option<()>;
}

pub struct Matrix {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

pub struct Bounds {
    pub left: i32,
    pub top: i32,
    pub stride: usize,
    pub rows: usize,
    pub cells: usize,
}

pub struct Reach {
    low: Point,
    high: Point,
}

pub fn place(points: &mut [Point], matrix: &Matrix) -> Option<Bounds> {
    let reach = transform(points, matrix)?;
    let first = f64x2_floor(reach.low);
    let size = f64x2_sub(f64x2_ceil(reach.high), first);
    let stride = f64x2_extract_lane::<0>(size) as usize + SPARE_COLUMNS;
    let rows = f64x2_extract_lane::<1>(size) as usize;
    let cells = stride.checked_mul(rows)?;
    if cells > MAX_CELLS {
        return None;
    }
    Some(Bounds {
        left: f64x2_extract_lane::<0>(first) as i32,
        top: f64x2_extract_lane::<1>(first) as i32,
        stride,
        rows,
        cells,
    })
}

pub fn transform(points: &mut [Point], matrix: &Matrix) -> Option<Reach> {
    if points.is_empty() {
        return None;
    }
    let across = f64x2(matrix.a, matrix.b);
    let down = f64x2(matrix.c, matrix.d);
    let shift = f64x2(matrix.e, matrix.f);
    let limit = f64x2_splat(MAX_POSITION);
    let mut reach = Reach {
        low: HIGHEST,
        high: LOWEST,
    };
    let mut near = u64x2_splat(u64::MAX);
    for point in points {
        let x = i64x2_shuffle::<0, 0>(*point, *point);
        let y = i64x2_shuffle::<1, 1>(*point, *point);
        let placed = f64x2_add(f64x2_add(f64x2_mul(across, x), f64x2_mul(down, y)), shift);
        near = v128_and(near, f64x2_lt(f64x2_abs(placed), limit));
        reach.low = f64x2_pmin(reach.low, placed);
        reach.high = f64x2_pmax(reach.high, placed);
        *point = placed;
    }
    i64x2_all_true(near).then_some(reach)
}

struct CellPen<'a> {
    cells: &'a mut [f32],
    bounds: &'a Bounds,
    at: (f32, f32),
    segments: usize,
}

impl Pen for CellPen<'_> {
    fn start(&mut self, at: Point) {
        self.at = narrow(at);
    }

    fn line(&mut self, to: Point) -> Option<()> {
        let to = narrow(to);
        area::add_line(self.cells, self.bounds.stride, self.at, to);
        self.at = to;
        self.segments += 1;
        Some(())
    }

    fn close(&mut self) -> Option<()> {
        Some(())
    }
}

fn narrow(point: Point) -> (f32, f32) {
    let narrowed = f32x4_demote_f64x2_zero(point);
    (
        f32x4_extract_lane::<0>(narrowed),
        f32x4_extract_lane::<1>(narrowed),
    )
}

pub fn accumulate(
    verbs: &[u8],
    points: &[Point],
    bounds: &Bounds,
    cells: &mut [f32],
) -> Option<usize> {
    let origin = f64x2(f64::from(bounds.left), f64::from(bounds.top));
    let mut pen = CellPen {
        cells,
        bounds,
        at: (0.0, 0.0),
        segments: 0,
    };
    trace(verbs, points, origin, &mut pen)?;
    Some(pen.segments)
}

pub fn trace(verbs: &[u8], points: &[Point], origin: Point, pen: &mut impl Pen) -> Option<()> {
    if verbs.first() != Some(&MOVE) {
        return None;
    }
    let mut placed = points.iter().map(|point| f64x2_sub(*point, origin));
    let mut start = ORIGIN;
    let mut current = start;
    for verb in verbs {
        match *verb {
            MOVE => {
                close(pen, start)?;
                start = placed.next()?;
                current = start;
                pen.start(start);
            }
            LINE => {
                current = placed.next()?;
                pen.line(current)?;
            }
            QUADRATIC => current = quadratic_to(pen, current, placed.next()?, placed.next()?)?,
            CUBIC => {
                current = cubic_to(pen, current, placed.next()?, placed.next()?, placed.next()?)?;
            }
            CLOSE => {
                close(pen, start)?;
                current = start;
            }
            _ => return None,
        }
    }
    if placed.next().is_some() {
        return None;
    }
    close(pen, start)
}

fn close(pen: &mut impl Pen, start: Point) -> Option<()> {
    pen.line(start)?;
    pen.close()
}

fn bend(first: Point, middle: Point, last: Point) -> Point {
    f64x2_sub(f64x2_add(first, last), f64x2_add(middle, middle))
}

fn segment_count(deviation: f64) -> usize {
    square_root(deviation * (1.0 / FLATTEN_TOLERANCE))
        .round_up()
        .clamp(1.0, MAX_CURVE_SEGMENTS) as usize
}

fn quadratic_to(pen: &mut impl Pen, start: Point, control: Point, end: Point) -> Option<Point> {
    let square = bend(start, control, end);
    let slope = f64x2_sub(control, start);
    let slope = f64x2_add(slope, slope);
    let lengths = f64x2_mul(square, square);
    let length = f64x2_extract_lane::<0>(lengths) + f64x2_extract_lane::<1>(lengths);
    let count = segment_count(square_root(length) * 0.25);
    let step = 1.0 / count as f64;
    for index in 1..count {
        let t = f64x2_splat(index as f64 * step);
        let rise = f64x2_add(f64x2_mul(square, t), slope);
        pen.line(f64x2_add(f64x2_mul(rise, t), start))?;
    }
    pen.line(end)?;
    Some(end)
}

fn cubic_to(
    pen: &mut impl Pen,
    start: Point,
    first: Point,
    second: Point,
    end: Point,
) -> Option<Point> {
    let three = f64x2_splat(3.0);
    let early = bend(start, first, second);
    let late = bend(first, second, end);
    let cube = f64x2_sub(late, early);
    let square = f64x2_mul(early, three);
    let slope = f64x2_mul(f64x2_sub(first, start), three);
    let across = i64x2_shuffle::<0, 2>(early, late);
    let down = i64x2_shuffle::<1, 3>(early, late);
    let lengths = f64x2_add(f64x2_mul(across, across), f64x2_mul(down, down));
    let length = f64x2_extract_lane::<0>(lengths).max(f64x2_extract_lane::<1>(lengths));
    let count = segment_count(square_root(length) * 0.75);
    let step = 1.0 / count as f64;
    for index in 1..count {
        let t = f64x2_splat(index as f64 * step);
        let rise = f64x2_add(f64x2_mul(cube, t), square);
        let rise = f64x2_add(f64x2_mul(rise, t), slope);
        pen.line(f64x2_add(f64x2_mul(rise, t), start))?;
    }
    pen.line(end)?;
    Some(end)
}
