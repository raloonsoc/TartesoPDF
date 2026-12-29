use crate::float::{least, length, most, whole_above, whole_below, within};

use core::ops::Range;

const EDGE_TOLERANCE: f64 = 1e-7;
const MINIMUM_DOUBLE_AREA: f64 = 1e-12;
const CLEARLY_OUT: f64 = -1.01 * EDGE_TOLERANCE;
const MASK_COLUMNS: i32 = 16;
const PIXEL_CENTRE: f64 = 0.5;

#[derive(Clone, Copy)]
pub struct Window {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Window {
    pub fn pixels(&self) -> usize {
        self.width() * (self.bottom - self.top).max(0) as usize
    }

    pub fn width(&self) -> usize {
        (self.right - self.left).max(0) as usize
    }
}

#[derive(Clone, Copy)]
pub struct Corner {
    pub x: f64,
    pub y: f64,
}

struct Edge {
    from: Corner,
    along: Corner,
    clearly_out: f64,
}

pub struct RowEdge {
    rise: f64,
    from: f64,
    along: Corner,
}

impl Edge {
    #[inline(always)]
    fn new(from: Corner, to: Corner, sign: f64) -> Self {
        let along = Corner {
            x: sign * (to.x - from.x),
            y: sign * (to.y - from.y),
        };
        Self {
            from,
            clearly_out: CLEARLY_OUT * (along.x.abs() + along.y.abs()),
            along,
        }
    }

    #[inline(always)]
    fn in_row(&self, y: f64) -> RowEdge {
        RowEdge {
            rise: self.along.x * (y - self.from.y),
            from: self.from.x,
            along: self.along,
        }
    }
}

impl RowEdge {
    #[inline(always)]
    pub fn side(&self, x: f64) -> f64 {
        self.rise - self.along.y * (x - self.from)
    }

    fn is_beyond_tolerance(&self, x: f64) -> bool {
        self.side(x) < -EDGE_TOLERANCE * length(self.along.x, self.along.y)
    }
}

pub struct TriangleRow {
    pub first: RowEdge,
    pub second: RowEdge,
    pub third: RowEdge,
    pub y: f64,
    clearly_out: f64,
}

impl TriangleRow {
    #[inline(always)]
    pub fn span(&self, left: i32, right: i32) -> Range<i32> {
        if right - left > MASK_COLUMNS {
            return self.wide_span(left, right);
        }
        let mut inside = 0_u32;
        let mut doubtful = false;
        let mut x = centre(left);
        for column in 0..right - left {
            let furthest = self.furthest(x);
            let is_in = furthest >= 0.0;
            inside |= u32::from(is_in) << column;
            doubtful |= !is_in & (furthest >= self.clearly_out);
            x += 1.0;
        }
        if doubtful {
            return self.wide_span(left, right);
        }
        let start = left + inside.trailing_zeros() as i32;
        start..start + inside.count_ones() as i32
    }

    #[inline(never)]
    fn wide_span(&self, left: i32, right: i32) -> Range<i32> {
        let mut start = left;
        while start < right && self.leaves_out(centre(start)) {
            start += 1;
        }
        let mut end = start;
        while end < right && !self.leaves_out(centre(end)) {
            end += 1;
        }
        start..end
    }

    #[inline(always)]
    fn furthest(&self, x: f64) -> f64 {
        least([self.first.side(x), self.second.side(x), self.third.side(x)])
    }

    #[inline(always)]
    fn leaves_out(&self, x: f64) -> bool {
        let furthest = self.furthest(x);
        if furthest >= 0.0 {
            return false;
        }
        furthest < self.clearly_out || self.is_beyond_tolerance(x)
    }

    #[inline(never)]
    fn is_beyond_tolerance(&self, x: f64) -> bool {
        self.first.is_beyond_tolerance(x)
            || self.second.is_beyond_tolerance(x)
            || self.third.is_beyond_tolerance(x)
    }
}

pub struct Triangle {
    first: Edge,
    second: Edge,
    third: Edge,
    clearly_out: f64,
    pub sign: f64,
    pub area: f64,
    pub reach: Window,
}

impl Triangle {
    #[inline(always)]
    pub fn inside(window: &Window, a: Corner, b: Corner, c: Corner) -> Option<Self> {
        let area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
        let sign = if area > MINIMUM_DOUBLE_AREA {
            1.0
        } else if area < -MINIMUM_DOUBLE_AREA {
            -1.0
        } else {
            return None;
        };
        let (left, right) = centres([a.x, b.x, c.x], window.left, window.right)?;
        let (top, bottom) = centres([a.y, b.y, c.y], window.top, window.bottom)?;
        let first = Edge::new(a, b, sign);
        let second = Edge::new(b, c, sign);
        let third = Edge::new(c, a, sign);
        Some(Self {
            clearly_out: least([first.clearly_out, second.clearly_out, third.clearly_out]),
            first,
            second,
            third,
            area: sign * area,
            sign,
            reach: Window {
                left,
                top,
                right,
                bottom,
            },
        })
    }

    #[inline(always)]
    pub fn in_row(&self, row: i32) -> TriangleRow {
        let y = centre(row);
        TriangleRow {
            first: self.first.in_row(y),
            second: self.second.in_row(y),
            third: self.third.in_row(y),
            y,
            clearly_out: self.clearly_out,
        }
    }
}

#[inline(always)]
fn centres(places: [f64; 3], low: i32, high: i32) -> Option<(i32, i32)> {
    let first = whole_above(within(least(places) - PIXEL_CENTRE, low, high));
    let last = whole_below(within(most(places) - PIXEL_CENTRE, low - 1, high - 1));
    (last >= first).then_some((first, last + 1))
}

#[inline(always)]
pub fn centre(pixel: i32) -> f64 {
    f64::from(pixel) + PIXEL_CENTRE
}
