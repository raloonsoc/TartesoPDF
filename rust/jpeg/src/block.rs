use crate::layout::BLOCK_AREA;
use crate::transform::{Line, SIDE};
use core::arch::wasm32::{f32x4_splat, v128, v128_store};

const LANES: usize = 4;

pub struct Block {
    coefficients: [f32; BLOCK_AREA],
    last_row: usize,
    columns: [Line; SIDE],
}

impl Block {
    pub const fn new() -> Self {
        Self {
            coefficients: [0.0; BLOCK_AREA],
            last_row: 0,
            columns: [[0.0; SIDE]; SIDE],
        }
    }

    #[inline(never)]
    pub fn clear(&mut self) {
        let (groups, _) = self.coefficients.as_chunks_mut::<LANES>();
        for group in groups {
            unsafe { v128_store(group.as_mut_ptr().cast::<v128>(), f32x4_splat(0.0)) }
        }
        self.last_row = 0;
    }

    #[inline(always)]
    pub fn set(&mut self, index: usize, coefficient: i32) {
        self.coefficients[index] = coefficient as f32;
        self.last_row = self.last_row.max(index / SIDE);
    }

    #[inline(always)]
    pub fn fills_only_first_row(&self) -> bool {
        self.last_row == 0
    }

    #[inline(always)]
    pub fn row(&self, row: usize) -> Line {
        core::array::from_fn(|column| self.coefficients[row * SIDE + column])
    }

    #[inline(always)]
    pub fn transform_columns(&mut self, transform: impl Fn(Line) -> Line) {
        for (index, column) in self.columns.iter_mut().enumerate() {
            *column = transform(core::array::from_fn(|row| {
                self.coefficients[row * SIDE + index]
            }));
        }
    }

    #[inline(always)]
    pub fn across(&self, row: usize) -> Line {
        core::array::from_fn(|index| self.columns[index][row])
    }
}
