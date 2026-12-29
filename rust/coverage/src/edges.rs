use crate::float::{at_least, at_most, whole_above, whole_below};
use crate::table::Table;

#[derive(Clone, Copy)]
pub struct Edges {
    pub x0: Table<f64>,
    pub y0: Table<f64>,
    pub x1: Table<f64>,
    pub y1: Table<f64>,
    pub direction: Table<i8>,
}

#[derive(Clone, Copy)]
pub struct Reach {
    pub min_x: f64,
    pub max_x: f64,
}

#[derive(Clone, Copy)]
pub struct Rows {
    pub first: i32,
    pub end: i32,
}

pub struct Bounds {
    pub rows: Rows,
    pub min_column: i32,
    pub max_column: i32,
}

impl Edges {
    #[inline(always)]
    pub fn x_at(&self, edge: usize, y: f64) -> f64 {
        let y0 = self.y0.get(edge);
        let x0 = self.x0.get(edge);
        let y1 = self.y1.get(edge);
        let span = y1 - y0;
        if y <= y0 || span <= 0.0 || !span.is_finite() {
            return x0;
        }
        let x1 = self.x1.get(edge);
        if y >= y1 {
            return x1;
        }
        let t = (y - y0) / span;
        if t >= 1.0 {
            return x1;
        }
        let difference = x1 - x0;
        if difference.is_finite() {
            return x0 + difference * t;
        }
        x0 * (1.0 - t) + x1 * t
    }

    #[inline(always)]
    pub fn reach(&self, edge: usize, top: f64, bottom: f64) -> Option<Reach> {
        let top_y = at_least(self.y0.get(edge), top);
        let bottom_y = at_most(self.y1.get(edge), bottom);
        if bottom_y <= top_y || top_y.is_nan() || bottom_y.is_nan() {
            return None;
        }
        let top_x = self.x_at(edge, top_y);
        let bottom_x = self.x_at(edge, bottom_y);
        if !top_x.is_finite() || !bottom_x.is_finite() {
            return None;
        }
        Some(Reach {
            min_x: at_most(top_x, bottom_x),
            max_x: at_least(top_x, bottom_x),
        })
    }

    #[inline(always)]
    pub fn touches(&self, edge: usize, top: f64, bottom: f64, width: f64) -> bool {
        let x0 = self.x0.get(edge);
        let x1 = self.x1.get(edge);
        if x0.abs() < width && x1.abs() < width {
            return true;
        }
        let top_x = self.x_at(edge, at_least(self.y0.get(edge), top));
        let bottom_x = self.x_at(edge, at_most(self.y1.get(edge), bottom));
        top_x.is_finite() && bottom_x.is_finite() && (top_x < width || bottom_x < width)
    }

    #[inline(always)]
    pub fn rows(&self, edge: usize, height: i32) -> Rows {
        let y0 = self.y0.get(edge);
        let y1 = self.y1.get(edge);
        Rows {
            first: if y0 <= 0.0 { 0 } else { whole_below(y0) },
            end: if y1 >= f64::from(height) {
                height
            } else {
                whole_above(y1)
            },
        }
    }

    #[inline(never)]
    pub fn bounds(&self, count: usize, width: i32, height: i32) -> Option<Bounds> {
        let limit = f64::from(width);
        let mut rows = Rows {
            first: height,
            end: 0,
        };
        let mut min_x = f64::INFINITY;
        let mut max_x = f64::NEG_INFINITY;
        for edge in 0..count {
            let Some(reach) = self.reach(edge, 0.0, f64::from(height)) else {
                continue;
            };
            if reach.max_x >= limit {
                max_x = limit;
            }
            if reach.min_x >= limit {
                continue;
            }
            let own = self.rows(edge, height);
            if own.first >= own.end {
                continue;
            }
            rows.first = rows.first.min(own.first);
            rows.end = rows.end.max(own.end);
            min_x = at_most(min_x, reach.min_x);
            max_x = at_least(max_x, at_most(reach.max_x, limit));
        }
        if rows.end <= rows.first {
            return None;
        }
        let min_column = whole_below(at_least(at_most(min_x, limit), 0.0));
        let max_column = whole_above(at_least(at_most(max_x, limit), 0.0));
        (max_column > min_column).then_some(Bounds {
            rows,
            min_column,
            max_column,
        })
    }

    pub fn count_visible(&self, count: usize, width: i32, first_row: i32, end_row: i32) -> i32 {
        let mut visible = 0;
        for edge in 0..count {
            let reach = self.reach(edge, f64::from(first_row), f64::from(end_row));
            visible += i32::from(reach.is_some_and(|reach| reach.min_x < f64::from(width)));
        }
        visible
    }
}
