use crate::area;
use crate::contours::Contours;
use crate::float::{Rounding, round_down, square_root};
use crate::layout::MAX_CELLS;

const FLATTEN_TOLERANCE: f64 = 0.1;
const MAX_CURVE_SEGMENTS: f64 = 512.0;
const MAX_POSITION: f64 = 1e6;
const SPARE_COLUMNS: usize = 2;

const MOVE: u8 = 0;
const LINE: u8 = 1;
const QUADRATIC: u8 = 2;
const CUBIC: u8 = 3;
const CLOSE: u8 = 4;

type Point = (f64, f64);

pub struct Matrix {
    pub a: f64,
    pub b: f64,
    pub c: f64,
    pub d: f64,
    pub e: f64,
    pub f: f64,
}

impl Matrix {
    fn apply(&self, x: f64, y: f64) -> Point {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }
}

pub struct Bounds {
    pub left: i32,
    pub top: i32,
    pub stride: usize,
    pub rows: usize,
}

pub fn bounds(points: &[f64], matrix: &Matrix) -> Option<Bounds> {
    let mut low = (f64::INFINITY, f64::INFINITY);
    let mut high = (f64::NEG_INFINITY, f64::NEG_INFINITY);
    for pair in points.chunks_exact(2) {
        let (x, y) = matrix.apply(pair[0], pair[1]);
        if !(x.abs() < MAX_POSITION && y.abs() < MAX_POSITION) {
            return None;
        }
        low = (low.0.min(x), low.1.min(y));
        high = (high.0.max(x), high.1.max(y));
    }
    if low.0 > high.0 {
        return None;
    }
    let left = round_down(low.0);
    let top = round_down(low.1);
    let stride = (high.0.round_up() - left) as usize + SPARE_COLUMNS;
    let rows = (high.1.round_up() - top) as usize;
    if stride * rows > MAX_CELLS {
        return None;
    }
    Some(Bounds {
        left: left as i32,
        top: top as i32,
        stride,
        rows,
    })
}

struct Pen<'a> {
    cells: &'a mut [f32],
    bounds: &'a Bounds,
    current: Point,
    segments: usize,
    contours: Contours,
}

impl Pen<'_> {
    fn line_to(&mut self, end: Point) {
        area::add_line(
            self.cells,
            self.bounds.stride,
            self.bounds.rows,
            self.current,
            end,
        );
        self.contours.add_line(self.current, end);
        self.current = end;
        self.segments += 1;
    }

    fn close(&mut self, start: Point) -> Option<()> {
        self.line_to(start);
        self.contours.finish().then_some(())
    }
}

pub fn accumulate(
    verbs: &[u8],
    points: &[f64],
    matrix: &Matrix,
    bounds: &Bounds,
    cells: &mut [f32],
) -> Option<usize> {
    if verbs.first() != Some(&MOVE) {
        return None;
    }
    let origin = (f64::from(bounds.left), f64::from(bounds.top));
    let mut pairs = points.chunks_exact(2).map(|pair| {
        let (x, y) = matrix.apply(pair[0], pair[1]);
        (x - origin.0, y - origin.1)
    });
    let mut pen = Pen {
        cells,
        bounds,
        current: (0.0, 0.0),
        segments: 0,
        contours: Contours::new(),
    };
    let mut start = (0.0, 0.0);
    for verb in verbs {
        match *verb {
            MOVE => {
                pen.close(start)?;
                start = pairs.next()?;
                pen.current = start;
            }
            LINE => pen.line_to(pairs.next()?),
            QUADRATIC => quadratic_to(&mut pen, pairs.next()?, pairs.next()?),
            CUBIC => cubic_to(&mut pen, pairs.next()?, pairs.next()?, pairs.next()?),
            CLOSE => pen.close(start)?,
            _ => return None,
        }
    }
    if pairs.next().is_some() {
        return None;
    }
    pen.close(start)?;
    Some(pen.segments)
}

fn second_difference(first: Point, middle: Point, last: Point) -> f64 {
    let x = first.0 - 2.0 * middle.0 + last.0;
    let y = first.1 - 2.0 * middle.1 + last.1;
    square_root(x * x + y * y)
}

fn segment_count(deviation: f64) -> f64 {
    square_root(deviation / FLATTEN_TOLERANCE)
        .round_up()
        .clamp(1.0, MAX_CURVE_SEGMENTS)
}

fn quadratic_to(pen: &mut Pen, control: Point, end: Point) {
    let start = pen.current;
    let count = segment_count(second_difference(start, control, end) / 4.0);
    for step in 1..=count as usize {
        let t = step as f64 / count;
        let inverse = 1.0 - t;
        let weights = (inverse * inverse, 2.0 * inverse * t, t * t);
        pen.line_to((
            weights.0 * start.0 + weights.1 * control.0 + weights.2 * end.0,
            weights.0 * start.1 + weights.1 * control.1 + weights.2 * end.1,
        ));
    }
}

fn cubic_to(pen: &mut Pen, first: Point, second: Point, end: Point) {
    let start = pen.current;
    let deviation =
        second_difference(start, first, second).max(second_difference(first, second, end)) * 0.75;
    let count = segment_count(deviation);
    for step in 1..=count as usize {
        let t = step as f64 / count;
        let inverse = 1.0 - t;
        let near = inverse * inverse;
        let far = t * t;
        let weights = (near * inverse, 3.0 * near * t, 3.0 * inverse * far, far * t);
        pen.line_to((
            weights.0 * start.0 + weights.1 * first.0 + weights.2 * second.0 + weights.3 * end.0,
            weights.0 * start.1 + weights.1 * first.1 + weights.2 * second.1 + weights.3 * end.1,
        ));
    }
}
