use crate::cells::{Cells, End};
use crate::edges::Edges;
use crate::sort::{Keyed, sort};
use crate::table::Table;

pub const MAX_CROSSINGS: usize = 2048;

#[derive(Clone, Copy)]
pub struct Bands {
    pub edges: Edges,
    pub cells: Cells,
    pub even_odd: bool,
    pub active: Table<u32>,
    pub ordered: Table<u32>,
    pub keys: Table<f64>,
    pub top_x: Table<f64>,
    pub bottom_x: Table<f64>,
    pub splits: Table<f64>,
}

#[derive(Clone, Copy)]
pub struct Band {
    pub top: f64,
    pub bottom: f64,
}

#[derive(Clone, Copy)]
struct Side {
    top: f64,
    bottom: f64,
}

impl Bands {
    #[inline(never)]
    pub fn add(&self, active: usize, band: Band, row: f64, outside: i32) {
        if active == 2 && self.add_pair(band, row, outside) {
            return;
        }
        for index in 0..active {
            let edge = self.active.get(index) as usize;
            self.top_x.set(index, self.edges.x_at(edge, band.top));
            self.bottom_x.set(index, self.edges.x_at(edge, band.bottom));
        }
        let splits = self.find_crossings(active, band);
        sort(&self.splits, splits);
        let mut top = band.top;
        for index in 0..splits {
            let bottom = self.splits.get(index);
            if bottom > top {
                self.add_uncrossed(active, Band { top, bottom }, row, outside);
                top = bottom;
            }
        }
        if band.bottom > top {
            let bottom = band.bottom;
            self.add_uncrossed(active, Band { top, bottom }, row, outside);
        }
    }

    #[inline(always)]
    fn add_pair(&self, band: Band, row: f64, outside: i32) -> bool {
        let edges = [self.active.get(0) as usize, self.active.get(1) as usize];
        let sides = edges.map(|edge| Side {
            top: self.edges.x_at(edge, band.top),
            bottom: self.edges.x_at(edge, band.bottom),
        });
        let above = sides[0].top - sides[1].top;
        let below = sides[0].bottom - sides[1].bottom;
        let first = if above <= 0.0 && below <= 0.0 && above + below < 0.0 {
            0
        } else if above >= 0.0 && below >= 0.0 && above + below > 0.0 {
            1
        } else {
            return false;
        };
        let mut winding = outside;
        for index in [first, 1 - first] {
            let before = winding;
            let direction = self.edges.direction.get(edges[index]);
            winding = self.wound(winding, i32::from(direction));
            if (before == 0) != (winding == 0) {
                let sign = if before == 0 { 1.0 } else { -1.0 };
                self.contribute(sides[index], band, row, sign);
            }
        }
        true
    }

    #[inline(always)]
    pub fn wound(&self, winding: i32, turns: i32) -> i32 {
        if self.even_odd {
            (winding + turns) & 1
        } else {
            winding + turns
        }
    }

    #[inline(always)]
    fn find_crossings(&self, active: usize, band: Band) -> usize {
        let mut count = 0;
        for first in 0..active {
            let top_first = self.top_x.get(first);
            let bottom_first = self.bottom_x.get(first);
            for second in first + 1..active {
                let above = top_first - self.top_x.get(second);
                let below = bottom_first - self.bottom_x.get(second);
                if !((above < 0.0 && below > 0.0) || (above > 0.0 && below < 0.0)) {
                    continue;
                }
                let y = band.top + above / (above - below) * (band.bottom - band.top);
                if y > band.top && y < band.bottom && count < MAX_CROSSINGS {
                    self.splits.set(count, y);
                    count += 1;
                }
            }
        }
        count
    }

    #[inline(always)]
    fn add_uncrossed(&self, active: usize, band: Band, row: f64, outside: i32) {
        let center = (band.top + band.bottom) / 2.0;
        for index in 0..active {
            let edge = self.active.get(index);
            self.ordered.set(index, edge);
            self.keys.set(index, self.edges.x_at(edge as usize, center));
        }
        self.sort_ordered(active);
        self.each_side(active, outside, |index, sign| {
            let edge = self.ordered.get(index) as usize;
            let side = Side {
                top: self.edges.x_at(edge, band.top),
                bottom: self.edges.x_at(edge, band.bottom),
            };
            self.contribute(side, band, row, sign);
        });
    }

    #[inline(always)]
    pub fn sort_ordered(&self, count: usize) {
        let keyed = Keyed {
            keys: self.keys,
            companion: self.ordered,
        };
        sort(&keyed, count);
    }

    #[inline(always)]
    pub fn each_side(&self, count: usize, outside: i32, mut apply: impl FnMut(usize, f64)) {
        let mut winding = outside;
        for index in 0..count {
            let edge = self.ordered.get(index) as usize;
            let before = winding;
            winding = self.wound(winding, i32::from(self.edges.direction.get(edge)));
            if (before == 0) != (winding == 0) {
                apply(index, if before == 0 { 1.0 } else { -1.0 });
            }
        }
    }

    #[inline(never)]
    fn contribute(&self, side: Side, band: Band, row: f64, sign: f64) {
        let Side {
            top: from,
            bottom: to,
        } = side;
        if !from.is_finite() || !to.is_finite() {
            return;
        }
        let start = End {
            t: band.top - row,
            x: self.cells.clamp(from),
        };
        let end = End {
            t: band.bottom - row,
            x: self.cells.clamp(to),
        };
        let width = f64::from(self.cells.width);
        if !straddles(from, to, 0.0) && !straddles(from, to, width) {
            self.cells.distribute(start, end, sign);
            return;
        }
        self.contribute_clamped(start, end, from, to, sign);
    }

    #[inline(never)]
    fn contribute_clamped(&self, start: End, end: End, from: f64, to: f64, sign: f64) {
        let width = f64::from(self.cells.width);
        let time_per_x = (end.t - start.t) / (to - from);
        let within = |t: f64| t > start.t && t < end.t;
        let zero = End {
            t: start.t - from * time_per_x,
            x: 0.0,
        };
        let right = End {
            t: start.t + (width - from) * time_per_x,
            x: width,
        };
        let has_zero = straddles(from, to, 0.0) && within(zero.t);
        let has_right = straddles(from, to, width) && within(right.t);
        let mut current = start;
        let zero_first = !has_zero || !has_right || zero.t < right.t;
        let ordered = if zero_first {
            [(has_zero, zero), (has_right, right)]
        } else {
            [(has_right, right), (has_zero, zero)]
        };
        for (_, crossing) in ordered.into_iter().filter(|(crosses, _)| *crosses) {
            self.cells.distribute(current, crossing, sign);
            current = crossing;
        }
        self.cells.distribute(current, end, sign);
    }
}

#[inline(always)]
fn straddles(from: f64, to: f64, limit: f64) -> bool {
    (from < limit && to > limit) || (from > limit && to < limit)
}
