use crate::cells::{BLOCK_CELLS, Cells};
use crate::edges::Bounds;
use crate::table::Table;

pub const ROW_MARK: u32 = 1 << 31;
const CONSTANT: u32 = 1;
const LEAST_CONSTANT: i32 = 8;
const HEADER_WORDS: usize = 2;
const LEAST_COVERAGE: f64 = 1e-4;
const WORDS_PER_CELL: usize = 2;
const SPARE_WORDS: usize = 8;
const LEAST_ROWS: usize = 2;

#[derive(Clone, Copy)]
pub struct Runs {
    pub words: Table<u32>,
}

pub struct Tail {
    pub used: usize,
    header: Option<usize>,
}

impl Runs {
    pub const fn row_words(width: usize) -> usize {
        width * WORDS_PER_CELL + SPARE_WORDS
    }

    pub const fn capacity(width: usize) -> usize {
        Self::row_words(width) * LEAST_ROWS
    }

    #[inline(never)]
    pub fn write_row(&self, tail: &mut Tail, row: i32, cells: &Cells, bounds: &Bounds) {
        self.push(tail, row as u32 | ROW_MARK);
        let mut running = 0.0;
        let mut column = bounds.min_column;
        while column < bounds.max_column {
            running += cells.cover.get(column as usize);
            let coverage = running + cells.area.get(column as usize);
            self.write_cell(tail, column, coverage);
            column += 1;
            let end = cells.untouched_end(column, bounds.max_column);
            if end - column >= LEAST_CONSTANT || running <= LEAST_COVERAGE {
                self.write_constant(tail, column, end, running);
                column = end;
            }
            while column < end {
                self.write_cell(tail, column, running);
                column += 1;
            }
        }
        tail.header = None;
    }

    #[inline(always)]
    fn write_cell(&self, tail: &mut Tail, column: i32, coverage: f64) {
        if coverage <= LEAST_COVERAGE {
            tail.header = None;
            return;
        }
        let header = tail.header.unwrap_or_else(|| {
            let header = tail.used;
            self.push(tail, column as u32);
            self.push(tail, 0);
            tail.header = Some(header);
            header
        });
        self.push(tail, narrowed(coverage));
        let length = (tail.used - header - HEADER_WORDS) as u32;
        self.words.set(header + 1, length << 1);
    }

    #[inline(always)]
    fn write_constant(&self, tail: &mut Tail, from: i32, to: i32, coverage: f64) {
        if to <= from {
            return;
        }
        tail.header = None;
        if coverage > LEAST_COVERAGE {
            self.push(tail, from as u32);
            self.push(tail, ((to - from) as u32) << 1 | CONSTANT);
            self.push(tail, narrowed(coverage));
        }
    }

    #[inline(always)]
    fn push(&self, tail: &mut Tail, word: u32) {
        self.words.set(tail.used, word);
        tail.used += 1;
    }
}

impl Tail {
    pub const fn new() -> Self {
        Self {
            used: 0,
            header: None,
        }
    }
}

impl Cells {
    #[inline(always)]
    fn untouched_end(&self, from: i32, to: i32) -> i32 {
        let mut end = from;
        while end < to {
            let cell = end as usize;
            if cell.is_multiple_of(BLOCK_CELLS) && self.marks.get(cell / BLOCK_CELLS) == 0 {
                end += BLOCK_CELLS as i32;
            } else if self.cover.get(cell) == 0.0 && self.area.get(cell) == 0.0 {
                end += 1;
            } else {
                return end;
            }
        }
        to
    }
}

#[inline(always)]
fn narrowed(coverage: f64) -> u32 {
    let bounded = if coverage > 1.0 { 1.0 } else { coverage };
    (bounded as f32).to_bits()
}
