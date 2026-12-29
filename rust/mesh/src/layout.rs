use crate::triangle::Window;
use core::slice;

const ALIGNMENT: u64 = 8;
const PATCH_CORNERS: usize = 4;
const PATCH_VERTEX_VALUES: usize = 4;
const COORDINATES: usize = 2;

unsafe extern "C" {
    static __heap_base: u8;
}

pub struct Table<Item> {
    first: *mut Item,
    length: usize,
}

impl<Item> Clone for Table<Item> {
    fn clone(&self) -> Self {
        *self
    }
}

impl<Item> Copy for Table<Item> {}

impl<Item: Copy> Table<Item> {
    #[inline(always)]
    pub fn get(self, index: usize) -> Item {
        assert!(index < self.length);
        unsafe { *self.first.add(index) }
    }

    #[inline(always)]
    pub fn set(self, index: usize, item: Item) {
        assert!(index < self.length);
        unsafe { *self.first.add(index) = item }
    }

    #[inline(always)]
    pub fn part(self, from: usize, length: usize) -> &'static [Item] {
        self.part_mut(from, length)
    }

    #[inline(always)]
    pub fn part_mut(self, from: usize, length: usize) -> &'static mut [Item] {
        assert!(from <= self.length && length <= self.length - from);
        unsafe { slice::from_raw_parts_mut(self.first.add(from), length) }
    }

    pub fn address(self) -> usize {
        self.first as usize
    }
}

pub struct Shape {
    pub window: Window,
    pub components: usize,
    pub patched: bool,
    pub vertex_count: usize,
}

impl Shape {
    pub fn vertex_values(&self) -> usize {
        if self.patched {
            PATCH_VERTEX_VALUES
        } else {
            COORDINATES + self.components
        }
    }
}

#[derive(Clone, Copy)]
pub struct Layout {
    pub vertices: Table<f64>,
    pub corners: Table<f64>,
    pub values: Table<f64>,
    pub parameters: Table<[f32; 2]>,
    pub owners: Table<i32>,
    pub end: u64,
}

struct Shelf {
    end: u64,
}

impl Shelf {
    fn table<Item: Copy>(&mut self, length: usize) -> Table<Item> {
        let first = self.end as usize as *mut Item;
        let bytes = length as u64 * size_of::<Item>() as u64;
        self.end += bytes.next_multiple_of(ALIGNMENT);
        Table { first, length }
    }
}

impl Layout {
    pub fn new(shape: &Shape) -> Self {
        let pixels = shape.window.pixels();
        let patched = if shape.patched { pixels } else { 0 };
        let start = (&raw const __heap_base) as u64;
        let mut shelf = Shelf {
            end: start.next_multiple_of(ALIGNMENT),
        };
        Self {
            vertices: shelf.table(shape.vertex_count * shape.vertex_values()),
            corners: shelf.table(PATCH_CORNERS * shape.components),
            values: shelf.table(pixels * shape.components),
            parameters: shelf.table(patched),
            owners: shelf.table(pixels),
            end: shelf.end,
        }
    }
}
