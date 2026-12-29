use crate::cells::{BLOCK_CELLS, Block};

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
    pub const fn at(address: usize, length: usize) -> Self {
        Self {
            first: address as *mut Item,
            length,
        }
    }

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
    pub fn swap(self, first: usize, second: usize) {
        let item = self.get(first);
        self.set(first, self.get(second));
        self.set(second, item);
    }

    pub fn part(self, start: usize, end: usize) -> Self {
        assert!(start <= end && end <= self.length);
        Self {
            first: self.first.wrapping_add(start),
            length: end - start,
        }
    }

    pub fn address(self) -> usize {
        self.first as usize
    }

    pub fn first_items(self, length: usize) -> Self {
        assert!(length <= self.length);
        Self { length, ..self }
    }

    pub fn fill_bytes(self, byte: u8) {
        unsafe { self.first.write_bytes(byte, self.length) }
    }
}

impl Table<f64> {
    #[inline(always)]
    pub fn block(self, from: usize) -> &'static mut Block {
        assert!(from + BLOCK_CELLS <= self.length);
        unsafe { &mut *self.first.add(from).cast::<Block>() }
    }
}
