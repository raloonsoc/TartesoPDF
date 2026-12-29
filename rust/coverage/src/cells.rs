use crate::float::{at_least, at_most, whole_above, whole_below};
use crate::table::Table;
use core::arch::wasm32::{f64x2_splat, v128, v128_store};

pub const BLOCK_CELLS: usize = 32;

pub type Block = [[f64; 2]; BLOCK_CELLS / 2];

#[derive(Clone, Copy)]
pub struct Cells {
    pub area: Table<f64>,
    pub cover: Table<f64>,
    pub marks: Table<u8>,
    pub width: i32,
}

#[derive(Clone, Copy)]
pub struct End {
    pub t: f64,
    pub x: f64,
}

impl Cells {
    #[inline(always)]
    pub fn clear(&self, from: i32, to: i32) {
        for block in from as usize / BLOCK_CELLS..=to as usize / BLOCK_CELLS {
            if self.marks.get(block) != 0 {
                self.marks.set(block, 0);
                wipe(self.area.block(block * BLOCK_CELLS));
                wipe(self.cover.block(block * BLOCK_CELLS));
            }
        }
    }

    #[inline(always)]
    fn mark(&self, from: f64, to: f64) {
        let first = from as usize / BLOCK_CELLS;
        let last = (to as usize + 1) / BLOCK_CELLS;
        for block in first..=last {
            self.marks.set(block, 1);
        }
    }

    #[inline(always)]
    pub fn clamp(&self, x: f64) -> f64 {
        let width = f64::from(self.width);
        if x <= 0.0 {
            0.0
        } else if x >= width {
            width
        } else {
            x
        }
    }

    #[inline(always)]
    pub fn distribute(&self, start: End, end: End, sign: f64) {
        let width = f64::from(self.width);
        let descends = end.t > start.t;
        if !descends || (start.x >= width && end.x >= width) {
            return;
        }
        self.mark(
            at_most(start.x, end.x),
            at_least(start.x, end.x).min(width - 1.0),
        );
        if start.x == end.x {
            self.drop_straight(start, end, sign);
        } else if start.x < end.x {
            self.advance_right(start, end, sign);
        } else {
            self.advance_left(start, end, sign);
        }
    }

    #[inline(always)]
    fn drop_straight(&self, start: End, end: End, sign: f64) {
        let height = end.t - start.t;
        let cell = whole_below(start.x);
        self.add_area(cell, sign * height * (f64::from(cell) + 1.0 - start.x));
        if cell < self.width {
            self.add_cover(cell + 1, sign * height);
        }
    }

    #[inline(always)]
    fn advance_right(&self, start: End, end: End, sign: f64) {
        let mut cell = whole_below(start.x);
        let mut current = start;
        while cell < self.width {
            let boundary = f64::from(cell) + 1.0;
            let next = if end.x <= boundary {
                end
            } else {
                crossing(start, end, boundary)
            };
            self.deposit(cell, current, next, sign);
            current = next;
            if current.t >= end.t {
                return;
            }
            cell += 1;
        }
    }

    #[inline(always)]
    fn advance_left(&self, start: End, end: End, sign: f64) {
        let mut cell = (whole_above(start.x) - 1).min(self.width - 1);
        let mut current = start;
        while cell >= 0 {
            let boundary = f64::from(cell);
            let next = if end.x >= boundary {
                end
            } else {
                crossing(start, end, boundary)
            };
            self.deposit(cell, current, next, sign);
            current = next;
            if current.t >= end.t {
                return;
            }
            cell -= 1;
        }
    }

    #[inline(always)]
    fn deposit(&self, cell: i32, from: End, to: End, sign: f64) {
        let height = to.t - from.t;
        if height > 0.0 {
            let side = f64::from(cell + 1);
            self.add_area(
                cell,
                sign * height * ((side - from.x) + (side - to.x)) * 0.5,
            );
            self.add_cover(cell + 1, sign * height);
        }
    }

    #[inline(always)]
    fn add_area(&self, cell: i32, amount: f64) {
        self.area
            .set(cell as usize, self.area.get(cell as usize) + amount);
    }

    #[inline(always)]
    fn add_cover(&self, cell: i32, amount: f64) {
        self.cover
            .set(cell as usize, self.cover.get(cell as usize) + amount);
    }
}

#[inline(always)]
fn crossing(start: End, end: End, boundary: f64) -> End {
    End {
        t: start.t + (boundary - start.x) / (end.x - start.x) * (end.t - start.t),
        x: boundary,
    }
}

#[inline(never)]
fn wipe(block: &mut Block) {
    for pair in block {
        unsafe { v128_store(pair.as_mut_ptr().cast::<v128>(), f64x2_splat(0.0)) }
    }
}
