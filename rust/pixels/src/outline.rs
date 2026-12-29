use crate::area;
use crate::float::{whole_above, whole_below};
use crate::layout::MAX_CELLS;
use core::ops::{Add, Mul, Sub};

const FLATTEN_TOLERANCE: f64 = 0.1;
const QUADRATIC_BEND: f64 = square(0.25 / FLATTEN_TOLERANCE);
const CUBIC_BEND: f64 = square(0.75 / FLATTEN_TOLERANCE);
const MAX_CURVE_SEGMENTS: usize = 512;
const MAX_POSITION: f64 = 1e6;
const SPARE_COLUMNS: usize = 2;

pub const MOVE: u8 = 0;
pub const LINE: u8 = 1;
pub const QUADRATIC: u8 = 2;
pub const CUBIC: u8 = 3;
pub const CLOSE: u8 = 4;

#[derive(Clone, Copy, PartialEq)]
#[repr(C)]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

pub const ORIGIN: Point = Point { x: 0.0, y: 0.0 };

impl Add for Point {
    type Output = Self;

    #[inline(always)]
    fn add(self, other: Self) -> Self {
        Self {
            x: self.x + other.x,
            y: self.y + other.y,
        }
    }
}

impl Sub for Point {
    type Output = Self;

    #[inline(always)]
    fn sub(self, other: Self) -> Self {
        Self {
            x: self.x - other.x,
            y: self.y - other.y,
        }
    }
}

impl Mul<f64> for Point {
    type Output = Self;

    #[inline(always)]
    fn mul(self, factor: f64) -> Self {
        Self {
            x: self.x * factor,
            y: self.y * factor,
        }
    }
}

impl Point {
    #[inline(always)]
    fn square_length(self) -> f64 {
        self.x * self.x + self.y * self.y
    }
}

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

impl Matrix {
    #[inline(always)]
    pub fn apply(&self, point: Point) -> Point {
        Point {
            x: self.a * point.x + self.c * point.y + self.e,
            y: self.b * point.x + self.d * point.y + self.f,
        }
    }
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

const fn square(value: f64) -> f64 {
    value * value
}

#[inline(never)]
pub fn place(points: &mut [Point], matrix: &Matrix) -> Option<Bounds> {
    let reach = transform(points, matrix)?;
    let left = whole_below(reach.low.x);
    let top = whole_below(reach.low.y);
    let stride = (whole_above(reach.high.x) - left) as usize + SPARE_COLUMNS;
    let rows = (whole_above(reach.high.y) - top) as usize;
    let cells = stride.checked_mul(rows)?;
    if cells > MAX_CELLS {
        return None;
    }
    Some(Bounds {
        left,
        top,
        stride,
        rows,
        cells,
    })
}

#[inline(always)]
pub fn transform(points: &mut [Point], matrix: &Matrix) -> Option<Reach> {
    if points.is_empty() {
        return None;
    }
    let mut reach = Reach {
        low: Point {
            x: f64::INFINITY,
            y: f64::INFINITY,
        },
        high: Point {
            x: f64::NEG_INFINITY,
            y: f64::NEG_INFINITY,
        },
    };
    for point in points {
        let x = matrix.a * point.x + matrix.c * point.y + matrix.e;
        let y = matrix.b * point.x + matrix.d * point.y + matrix.f;
        if !(x.abs() < MAX_POSITION && y.abs() < MAX_POSITION) {
            return None;
        }
        reach.low.x = if x < reach.low.x { x } else { reach.low.x };
        reach.low.y = if y < reach.low.y { y } else { reach.low.y };
        reach.high.x = if x > reach.high.x { x } else { reach.high.x };
        reach.high.y = if y > reach.high.y { y } else { reach.high.y };
        *point = Point { x, y };
    }
    Some(reach)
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
    (point.x as f32, point.y as f32)
}

#[inline(never)]
pub fn accumulate(
    verbs: &[u8],
    points: &[Point],
    bounds: &Bounds,
    cells: &mut [f32],
) -> Option<usize> {
    let origin = Point {
        x: f64::from(bounds.left),
        y: f64::from(bounds.top),
    };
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
    let mut placed = points.iter().map(|point| *point - origin);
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
    first + last - (middle + middle)
}

fn segment_count(fourth_power: f64) -> usize {
    let mut count = 1;
    while count < MAX_CURVE_SEGMENTS && square(square(count as f64)) < fourth_power {
        count += 1;
    }
    count
}

fn quadratic_to(pen: &mut impl Pen, start: Point, control: Point, end: Point) -> Option<Point> {
    let square = bend(start, control, end);
    let slope = (control - start) * 2.0;
    let count = segment_count(square.square_length() * QUADRATIC_BEND);
    let step = 1.0 / count as f64;
    for index in 1..count {
        let t = index as f64 * step;
        pen.line((square * t + slope) * t + start)?;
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
    let early = bend(start, first, second);
    let late = bend(first, second, end);
    let cube = late - early;
    let square = early * 3.0;
    let slope = (first - start) * 3.0;
    let length = early.square_length().max(late.square_length());
    let count = segment_count(length * CUBIC_BEND);
    let step = 1.0 / count as f64;
    for index in 1..count {
        let t = index as f64 * step;
        pen.line(((cube * t + square) * t + slope) * t + start)?;
    }
    pen.line(end)?;
    Some(end)
}
