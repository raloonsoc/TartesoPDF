use crate::blend::{Ink, OPAQUE, Target};
use crate::float::whole_below;
use crate::layout;
use crate::outline::{Matrix, Point};

const MAX_VERTICES: usize = 64;
const SCRATCH_POINTS: usize = MAX_VERTICES * 5;
const SIDE: i32 = 2;
const WINDOW_CELLS: usize = (SIDE * SIDE) as usize;
const MAX_EXTENT: f64 = 1.0;
const MAX_CHANNEL: f64 = 255.0;

struct Corners {
    min: Point,
    max: Point,
}

#[derive(Clone, Copy)]
enum Axis {
    X,
    Y,
}

#[derive(Clone, Copy)]
pub struct Shape {
    pub vertices: usize,
    pub known_convex: bool,
}

#[inline(never)]
pub fn paint(shape: Shape, matrix: &Matrix, target: &Target, color: u32, opacity: f64) -> bool {
    if shape.vertices > MAX_VERTICES {
        return false;
    }
    let (vertices, scratch) = layout::points(SCRATCH_POINTS * 2).split_at_mut(MAX_VERTICES);
    let (left, other) = scratch.split_at_mut(MAX_VERTICES * 2);
    let vertices = &mut vertices[..shape.vertices];
    for vertex in vertices.iter_mut() {
        *vertex = matrix.apply(*vertex);
    }
    let vertices = &*vertices;
    if !shape.known_convex && !is_convex(vertices) {
        return false;
    }
    let Some(corners) = corners(vertices) else {
        return false;
    };
    let column = whole_below(corners.min.x);
    let row = whole_below(corners.min.y);
    let split = Point {
        x: f64::from(column) + 1.0,
        y: f64::from(row) + 1.0,
    };
    let Some(window) = Window::around(target, column, row) else {
        return true;
    };
    let cover = |right: i32, below: i32, coverage: f64| {
        window.cover(column + right, row + below, coverage, color, opacity);
    };
    let total = area(vertices);
    if corners.max.x <= split.x && corners.max.y <= split.y {
        cover(0, 0, total);
        return true;
    }
    let left_count = clip_below(vertices, left, Axis::X, split.x);
    let corner_count = clip_below(&left[..left_count], other, Axis::Y, split.y);
    let left_area = area(&left[..left_count]);
    let corner_area = area(&other[..corner_count]);
    let top_count = clip_below(vertices, other, Axis::Y, split.y);
    let top_area = area(&other[..top_count]);
    cover(0, 0, corner_area);
    cover(1, 0, top_area - corner_area);
    cover(0, 1, left_area - corner_area);
    cover(1, 1, total - left_area - top_area + corner_area);
    true
}

#[inline(always)]
fn is_convex(vertices: &[Point]) -> bool {
    let count = vertices.len();
    let mut positive = false;
    let mut negative = false;
    for (index, vertex) in vertices.iter().enumerate() {
        let next = vertices[(index + 1) % count];
        let after = vertices[(index + 2) % count];
        let turn =
            (next.x - vertex.x) * (after.y - next.y) - (next.y - vertex.y) * (after.x - next.x);
        positive |= turn > 0.0;
        negative |= turn < 0.0;
    }
    !(positive && negative)
}

#[inline(always)]
fn corners(vertices: &[Point]) -> Option<Corners> {
    let first = *vertices.first()?;
    let mut corners = Corners {
        min: first,
        max: first,
    };
    for vertex in vertices {
        if !vertex.x.is_finite() || !vertex.y.is_finite() {
            return None;
        }
        corners.min.x = corners.min.x.min(vertex.x);
        corners.min.y = corners.min.y.min(vertex.y);
        corners.max.x = corners.max.x.max(vertex.x);
        corners.max.y = corners.max.y.max(vertex.y);
    }
    let width = corners.max.x - corners.min.x;
    let height = corners.max.y - corners.min.y;
    (width <= MAX_EXTENT && height <= MAX_EXTENT).then_some(corners)
}

#[inline(always)]
fn clip_below(source: &[Point], kept: &mut [Point], axis: Axis, limit: f64) -> usize {
    let along = |point: Point| match axis {
        Axis::X => point.x,
        Axis::Y => point.y,
    };
    let mut count = 0;
    for (index, &vertex) in source.iter().enumerate() {
        let next = source[if index + 1 == source.len() {
            0
        } else {
            index + 1
        }];
        let inside = along(vertex) <= limit;
        if inside {
            kept[count] = vertex;
            count += 1;
        }
        if inside != (along(next) <= limit) {
            let part = (limit - along(vertex)) / (along(next) - along(vertex));
            kept[count] = vertex + (next - vertex) * part;
            count += 1;
        }
    }
    count
}

#[inline(always)]
fn area(points: &[Point]) -> f64 {
    let Some((&origin, rest)) = points.split_first() else {
        return 0.0;
    };
    let mut twice = 0.0;
    for pair in rest.windows(2) {
        let first = pair[0] - origin;
        let second = pair[1] - origin;
        twice += first.x * second.y - second.x * first.y;
    }
    twice.abs() / 2.0
}

struct Window<'target> {
    target: &'target Target,
    masked: bool,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl<'target> Window<'target> {
    #[inline(always)]
    fn around(target: &'target Target, column: i32, row: i32) -> Option<Self> {
        let mut window = Self {
            target,
            masked: false,
            left: target.left.max(0).max(column),
            top: target.top.max(0).max(row),
            right: target
                .right
                .min(target.width as i32)
                .min(column.saturating_add(SIDE)),
            bottom: target
                .bottom
                .min(target.height as i32)
                .min(row.saturating_add(SIDE)),
        };
        if window.left >= window.right || window.top >= window.bottom {
            return None;
        }
        window.masked = target.weighs(window.left, window.top, window.right, window.bottom);
        Some(window)
    }

    #[inline(always)]
    fn cover(&self, column: i32, row: i32, coverage: f64, color: u32, opacity: f64) {
        let outside = column < self.left
            || column >= self.right
            || row < self.top
            || row >= self.bottom
            || !self.target.stripes.paints(row);
        if outside || coverage.is_nan() || coverage <= 0.0 {
            return;
        }
        let alpha = coverage.min(1.0) * self.weight(column, row) * opacity;
        if alpha <= 0.0 {
            return;
        }
        let surface = layout::surface(self.target.width * self.target.height);
        let pixel = &mut surface[row as usize * self.target.width + column as usize];
        *pixel = over(*pixel, color, alpha);
    }

    #[inline(always)]
    fn weight(&self, column: i32, row: i32) -> f64 {
        if !self.masked {
            return 1.0;
        }
        let stride = self.right - self.left;
        let index = (row - self.top) * stride + column - self.left;
        f64::from(layout::mask(WINDOW_CELLS)[index as usize])
    }
}

#[inline(always)]
fn over(backdrop: u32, color: u32, alpha: f64) -> u32 {
    if alpha >= 1.0 {
        return color | OPAQUE;
    }
    match backdrop >> 24 {
        0 => color | (((alpha * MAX_CHANNEL + 0.5) as u32) << 24),
        255 => {
            let mixed = |shift: u32| {
                let below = f64::from((backdrop >> shift) & 0xff);
                let above = f64::from((color >> shift) & 0xff);
                ((below + (above - below) * alpha + 0.5) as u32) << shift
            };
            mixed(0) | mixed(8) | mixed(16) | OPAQUE
        }
        _ => over_translucent(backdrop, color, alpha),
    }
}

#[inline(never)]
fn over_translucent(backdrop: u32, color: u32, alpha: f64) -> u32 {
    Ink::new(color, 1.0).over(backdrop, alpha as f32)
}
