use crate::layout::{self, CHANNELS, INKS, NODES};
use core::arch::wasm32::*;

const MAX_LEVEL: u32 = 255;
const HALF_NODE: u32 = 0xff00 / 2;
const READY_SHIFT: u32 = 48;
const NODE_BITS: u32 = 8;
const LEVEL_RECIPROCAL: u32 = 0x8081;
const LEVEL_RECIPROCAL_BITS: u32 = 23;
const LAST_CELL: u32 = NODES as u32 - 2;
const CELL_BITS: u32 = 3;
const STRIDE_BITS: u32 = 10;
const STRIDE_MASK: u32 = (1 << STRIDE_BITS) - 1;
const STRIDES: v128 = u32x4(729, 81, 9, 1);

#[link(wasm_import_module = "lattice")]
unsafe extern "C" {
    fn fill_node(index: usize);
}

fn node(index: u32) -> v128 {
    let index = index as usize;
    let node = layout::node(index);
    unsafe {
        let mut packed = node.cast::<u64>().read();
        if packed >> READY_SHIFT == 0 {
            fill_node(index);
            packed = node.cast::<u64>().read_volatile();
        }
        u32x4_extend_low_u16x8(u64x2_splat(packed))
    }
}

fn divided_by_level(values: v128) -> v128 {
    u32x4_shr(
        u32x4_mul(values, u32x4_splat(LEVEL_RECIPROCAL)),
        LEVEL_RECIPROCAL_BITS,
    )
}

fn sorted(ranks: v128) -> v128 {
    let swapped = i32x4_shuffle::<1, 0, 3, 2>(ranks, ranks);
    let high = u32x4_max(ranks, swapped);
    let low = u32x4_min(ranks, swapped);
    let pairs = i32x4_shuffle::<0, 4, 2, 6>(high, low);
    let crossed = i32x4_shuffle::<2, 3, 0, 1>(pairs, pairs);
    let above = u32x4_max(pairs, crossed);
    let below = u32x4_min(pairs, crossed);
    let ends = i32x4_shuffle::<0, 1, 4, 5>(above, below);
    let turned = i32x4_shuffle::<0, 2, 1, 3>(ends, ends);
    i32x4_shuffle::<0, 1, 6, 7>(u32x4_max(ends, turned), u32x4_min(ends, turned))
}

pub fn convert(inks: [u8; INKS]) -> [u8; CHANNELS] {
    let packed = u32x4_splat(u32::from_le_bytes(inks));
    let levels = u32x4_extend_low_u16x8(u16x8_extend_low_u8x16(packed));
    let scaled = u32x4_shl(levels, CELL_BITS);
    let cells = u32x4_min(divided_by_level(scaled), u32x4_splat(LAST_CELL));
    let inside = u32x4_sub(scaled, u32x4_mul(cells, u32x4_splat(MAX_LEVEL)));
    let steps = sorted(v128_or(u32x4_shl(inside, STRIDE_BITS), STRIDES));
    let offsets = u32x4_mul(cells, STRIDES);
    let mut corner = u32x4_extract_lane::<0>(offsets)
        + u32x4_extract_lane::<1>(offsets)
        + u32x4_extract_lane::<2>(offsets)
        + u32x4_extract_lane::<3>(offsets);
    let mut sum = u32x4_splat(HALF_NODE);
    let mut remaining = MAX_LEVEL;
    for step in [
        u32x4_extract_lane::<0>(steps),
        u32x4_extract_lane::<1>(steps),
        u32x4_extract_lane::<2>(steps),
        u32x4_extract_lane::<3>(steps),
    ] {
        let weight = step >> STRIDE_BITS;
        sum = u32x4_add(
            sum,
            u32x4_mul(node(corner), u32x4_splat(remaining - weight)),
        );
        remaining = weight;
        corner += step & STRIDE_MASK;
    }
    sum = u32x4_add(sum, u32x4_mul(node(corner), u32x4_splat(remaining)));
    let color = divided_by_level(u32x4_shr(sum, NODE_BITS));
    [
        u32x4_extract_lane::<0>(color) as u8,
        u32x4_extract_lane::<1>(color) as u8,
        u32x4_extract_lane::<2>(color) as u8,
    ]
}
