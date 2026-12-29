use crate::layout::{self, INKS, NODES};

const MAX_LEVEL: u32 = 255;
const HALF_NODE: u32 = 0xff00 / 2;
const READY_SHIFT: u32 = 48;
const NODE_BITS: u32 = 8;
const LEVEL_BITS: u32 = 8;
const LEVEL_RECIPROCAL: u32 = 0x8081;
const LEVEL_RECIPROCAL_BITS: u32 = 23;
const LAST_CELL: u32 = NODES as u32 - 2;
const CELL_BITS: u32 = 3;
const OPAQUE: u32 = 0xff00_0000;
const STRIDE_BITS: u32 = 10;
const STRIDE_MASK: u32 = (1 << STRIDE_BITS) - 1;
const STRIDES: [u32; INKS] = [729, 81, 9, 1];
const OUTER_CHANNELS: u64 = 0x0000_ffff_0000_ffff;
const MIDDLE_CHANNEL: u64 = 0xffff;
const CHANNEL_BITS: u32 = 16;
const OUTER_HALVES: u64 = HALF_NODE as u64 * 0x0000_0001_0000_0001;

#[link(wasm_import_module = "lattice")]
unsafe extern "C" {
    fn fill_node(index: usize);
}

fn node(index: u32) -> u64 {
    let index = index as usize;
    let node = layout::node(index).cast::<u64>();
    unsafe {
        let packed = node.read();
        if packed >> READY_SHIFT != 0 {
            return packed;
        }
        fill_node(index);
        node.read_volatile()
    }
}

fn divided_by_level(value: u32) -> u32 {
    (value * LEVEL_RECIPROCAL) >> LEVEL_RECIPROCAL_BITS
}

struct Sum {
    outer: u64,
    middle: u32,
}

impl Sum {
    fn add(&mut self, node: u64, weight: u32) {
        self.outer += (node & OUTER_CHANNELS) * u64::from(weight);
        self.middle += (node >> CHANNEL_BITS & MIDDLE_CHANNEL) as u32 * weight;
    }

    fn color(&self) -> u32 {
        let red = divided_by_level(self.outer as u32 >> NODE_BITS);
        let green = divided_by_level(self.middle >> NODE_BITS);
        let blue = divided_by_level((self.outer >> u32::BITS) as u32 >> NODE_BITS);
        red | green << LEVEL_BITS | blue << (2 * LEVEL_BITS) | OPAQUE
    }
}

#[inline(never)]
pub fn convert(inks: u32) -> u32 {
    let mut corner = 0;
    let mut rank = |axis: usize| {
        let scaled = (inks >> (axis as u32 * LEVEL_BITS) & MAX_LEVEL) << CELL_BITS;
        let cell = divided_by_level(scaled).min(LAST_CELL);
        corner += cell * STRIDES[axis];
        (scaled - cell * MAX_LEVEL) << STRIDE_BITS | STRIDES[axis]
    };
    let (cyan, magenta, yellow, black) = (rank(0), rank(1), rank(2), rank(3));
    let (high, low) = (cyan.max(magenta), cyan.min(magenta));
    let (upper, lower) = (yellow.max(black), yellow.min(black));
    let (middle, other) = (high.min(upper), low.max(lower));
    let mut sum = Sum {
        outer: OUTER_HALVES,
        middle: HALF_NODE,
    };
    let mut remaining = MAX_LEVEL;
    let mut advance = |step: u32| {
        let weight = step >> STRIDE_BITS;
        sum.add(node(corner), remaining - weight);
        remaining = weight;
        corner += step & STRIDE_MASK;
    };
    advance(high.max(upper));
    advance(middle.max(other));
    advance(middle.min(other));
    advance(low.min(lower));
    sum.add(node(corner), remaining);
    sum.color()
}
