use crate::table::Table;

const MAX_INSERTED: usize = 32;
const MAX_SWAPS_PER_ITEM: usize = 8;

pub trait Sortable {
    fn key(&self, index: usize) -> f64;
    fn swap(&self, first: usize, second: usize);
}

impl Sortable for Table<f64> {
    #[inline(always)]
    fn key(&self, index: usize) -> f64 {
        self.get(index)
    }

    #[inline(always)]
    fn swap(&self, first: usize, second: usize) {
        Table::swap(*self, first, second);
    }
}

#[derive(Clone, Copy)]
pub struct Keyed<Companion> {
    pub keys: Table<f64>,
    pub companion: Table<Companion>,
}

impl<Companion: Copy> Sortable for Keyed<Companion> {
    #[inline(always)]
    fn key(&self, index: usize) -> f64 {
        self.keys.get(index)
    }

    #[inline(always)]
    fn swap(&self, first: usize, second: usize) {
        self.keys.swap(first, second);
        self.companion.swap(first, second);
    }
}

#[inline(always)]
pub fn sort(items: &impl Sortable, count: usize) {
    if count <= MAX_INSERTED {
        insert_in_order(items, count);
    } else {
        heap_sort(items, count);
    }
}

#[inline(never)]
pub fn sort_nearly_ordered(items: &impl Sortable, count: usize) {
    let mut swaps = count * MAX_SWAPS_PER_ITEM;
    for index in 1..count {
        let mut place = index;
        while place > 0 && items.key(place - 1) > items.key(place) {
            if swaps == 0 {
                heap_sort(items, count);
                return;
            }
            items.swap(place - 1, place);
            place -= 1;
            swaps -= 1;
        }
    }
}

#[inline(always)]
fn insert_in_order(items: &impl Sortable, count: usize) {
    for index in 1..count {
        let mut place = index;
        while place > 0 && items.key(place - 1) > items.key(place) {
            items.swap(place - 1, place);
            place -= 1;
        }
    }
}

#[inline(never)]
fn heap_sort(items: &impl Sortable, count: usize) {
    for root in (0..count / 2).rev() {
        sift(items, root, count);
    }
    for end in (1..count).rev() {
        items.swap(0, end);
        sift(items, 0, end);
    }
}

#[inline(always)]
fn sift(items: &impl Sortable, from: usize, count: usize) {
    let mut root = from;
    loop {
        let mut child = root * 2 + 1;
        if child >= count {
            return;
        }
        if child + 1 < count && items.key(child + 1) > items.key(child) {
            child += 1;
        }
        if items.key(child) <= items.key(root) {
            return;
        }
        items.swap(root, child);
        root = child;
    }
}
