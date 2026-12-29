use crate::apart::Piece;
use crate::contours::{Reach, Segment};
use crate::direct::{MAX_ROWS, RING_ROWS, Row};
use crate::image::Span;
use crate::outline::Point;
use crate::speck::{Contour, PIECE_SLOTS, Scratch};
use core::arch::wasm32::v128;
use core::slice;

pub const MAX_VERBS: usize = 1024;
pub const MAX_COORDINATES: usize = MAX_VERBS * 6;
pub const MAX_CELLS: usize = 1 << 16;
pub const MIN_COVERAGE: f32 = 1e-4;
pub const SOURCE_PADDING: usize = 4;
pub const MAX_SEGMENTS: usize = 2048;

pub const PHASE_BYTES: usize = SURFACE_ADDRESS - MASK_ADDRESS;

const VERBS_ADDRESS: usize = 128 * 1024;
const POINTS_ADDRESS: usize = VERBS_ADDRESS + MAX_VERBS;
const CELLS_ADDRESS: usize = POINTS_ADDRESS + MAX_COORDINATES * 8;
const MASK_ADDRESS: usize = 448 * 1024;
const SURFACE_ADDRESS: usize = 704 * 1024;
const IMAGE_ADDRESS: usize = 192 * 1024;
const IMAGE_CELL_BYTES: usize = 3 * size_of::<v128>() + size_of::<Span>() + size_of::<f32>();

const RING_ROW_WORDS: usize = 3 * size_of::<v128>() / size_of::<u32>() / RING_ROWS;

const REACHES_ADDRESS: usize = CELLS_ADDRESS + MAX_SEGMENTS * size_of::<Segment>();

const CONTOURS_ADDRESS: usize = CELLS_ADDRESS + PIECE_SLOTS * size_of::<Piece>();

const _: () = assert!(CONTOURS_ADDRESS.is_multiple_of(size_of::<f64>()));
const _: () = assert!(CONTOURS_ADDRESS + MAX_VERBS * size_of::<Contour>() <= MASK_ADDRESS);
const _: () = assert!(POINTS_ADDRESS.is_multiple_of(size_of::<Point>()));
const _: () = assert!(CELLS_ADDRESS.is_multiple_of(size_of::<v128>()));
const _: () = assert!(REACHES_ADDRESS + MAX_SEGMENTS * size_of::<Reach>() <= MASK_ADDRESS);
const _: () = assert!(CELLS_ADDRESS + MAX_CELLS * 4 <= MASK_ADDRESS);
const _: () = assert!(MASK_ADDRESS + MAX_CELLS * 4 <= SURFACE_ADDRESS);

pub fn verbs(count: usize) -> &'static [u8] {
    assert!(count <= MAX_VERBS);
    unsafe { slice::from_raw_parts(VERBS_ADDRESS as *const u8, count) }
}

pub fn points(coordinates: usize) -> &'static mut [Point] {
    assert!(coordinates <= MAX_COORDINATES);
    unsafe { slice::from_raw_parts_mut(POINTS_ADDRESS as *mut Point, coordinates / 2) }
}

pub fn cells(count: usize) -> &'static mut [f32] {
    assert!(count <= MAX_CELLS);
    unsafe { slice::from_raw_parts_mut(CELLS_ADDRESS as *mut f32, count) }
}

pub struct ProofLines {
    pub segments: &'static mut [Segment],
    pub reaches: &'static mut [Reach],
}

pub fn proof_lines() -> ProofLines {
    unsafe {
        ProofLines {
            segments: slice::from_raw_parts_mut(CELLS_ADDRESS as *mut Segment, MAX_SEGMENTS),
            reaches: slice::from_raw_parts_mut(REACHES_ADDRESS as *mut Reach, MAX_SEGMENTS),
        }
    }
}

pub fn speck_scratch() -> Scratch<'static> {
    unsafe {
        Scratch {
            pieces: slice::from_raw_parts_mut(CELLS_ADDRESS as *mut Piece, PIECE_SLOTS),
            contours: slice::from_raw_parts_mut(CONTOURS_ADDRESS as *mut Contour, MAX_VERBS),
        }
    }
}

pub fn mask(count: usize) -> &'static [f32] {
    assert!(count <= MAX_CELLS);
    unsafe { slice::from_raw_parts(MASK_ADDRESS as *const f32, count) }
}

pub fn channels_of(lines: &mut [v128]) -> &mut [[f32; 4]] {
    unsafe { slice::from_raw_parts_mut(lines.as_mut_ptr().cast(), lines.len()) }
}

pub fn table<Item>(address: usize, count: usize) -> &'static [Item] {
    let end = core::arch::wasm32::memory_size(0) * 65536;
    assert!(address >= SURFACE_ADDRESS && address <= end);
    assert!(count <= (end - address) / size_of::<Item>());
    let first = address as *const Item;
    assert!(first.is_aligned());
    unsafe { slice::from_raw_parts(first, count) }
}

pub fn phase_marks(phases: usize) -> &'static mut [u8] {
    assert!(phases <= PHASE_BYTES);
    unsafe { slice::from_raw_parts_mut((SURFACE_ADDRESS - phases) as *mut u8, phases) }
}

#[inline(always)]
pub fn phase_weights(phases: usize, from: usize, count: usize) -> &'static mut [u16] {
    assert!((from + count) * size_of::<u16>() + phases <= PHASE_BYTES);
    unsafe { slice::from_raw_parts_mut((MASK_ADDRESS as *mut u16).add(from), count) }
}

pub fn surface(pixels: usize) -> &'static mut [u32] {
    assert!(pixels <= (core::arch::wasm32::memory_size(0) * 65536 - SURFACE_ADDRESS) / 4);
    unsafe { slice::from_raw_parts_mut(SURFACE_ADDRESS as *mut u32, pixels) }
}

pub fn surface_bytes(count: usize) -> &'static [u8] {
    let length = count + SOURCE_PADDING;
    assert!(length <= core::arch::wasm32::memory_size(0) * 65536 - SURFACE_ADDRESS);
    unsafe { slice::from_raw_parts(SURFACE_ADDRESS as *const u8, length) }
}

pub struct ImageLines {
    pub total: &'static mut [v128],
    pub slots: [&'static mut [v128]; 2],
    pub spans: &'static [Span],
    pub weights: &'static mut [f32],
    pub source: &'static [u8],
}

pub fn image_lines(count: usize, source_bytes: usize) -> ImageLines {
    let source_length = source_bytes + SOURCE_PADDING;
    assert!(count <= MAX_CELLS && source_bytes <= SURFACE_ADDRESS);
    assert!(IMAGE_ADDRESS + count * IMAGE_CELL_BYTES + source_length <= SURFACE_ADDRESS);
    let row = count * size_of::<v128>();
    let spans = IMAGE_ADDRESS + 3 * row;
    let weights = spans + count * size_of::<Span>();
    let source = weights + count * size_of::<f32>();
    unsafe {
        ImageLines {
            total: slice::from_raw_parts_mut(IMAGE_ADDRESS as *mut v128, count),
            slots: [
                slice::from_raw_parts_mut((IMAGE_ADDRESS + row) as *mut v128, count),
                slice::from_raw_parts_mut((IMAGE_ADDRESS + 2 * row) as *mut v128, count),
            ],
            spans: slice::from_raw_parts(spans as *const Span, count),
            weights: slice::from_raw_parts_mut(weights as *mut f32, count),
            source: slice::from_raw_parts(source as *const u8, source_length),
        }
    }
}

pub struct DirectLines {
    rows: [Row<'static>; MAX_ROWS],
    row_count: usize,
    pub spans: &'static [Span],
    pub weights: &'static [f32],
}

impl DirectLines {
    pub fn rows(&self) -> &[Row<'static>] {
        &self.rows[..self.row_count]
    }
}

pub fn direct_lines(
    count: usize,
    first: usize,
    row_count: usize,
    weights: [f32; MAX_ROWS],
) -> DirectLines {
    let lines = image_lines(count, 0);
    DirectLines {
        rows: core::array::from_fn(|index| Row {
            pixels: ring_row(count, first + index),
            weight: weights[index],
        }),
        row_count,
        spans: lines.spans,
        weights: lines.weights,
    }
}

pub fn ring_row(count: usize, index: usize) -> &'static mut [u32] {
    assert!(count <= MAX_CELLS);
    let words = count * RING_ROW_WORDS;
    let address = IMAGE_ADDRESS + (index % RING_ROWS) * words * size_of::<u32>();
    unsafe { slice::from_raw_parts_mut(address as *mut u32, words) }
}

impl ImageLines {
    pub fn colors(&self, count: usize) -> &'static [u32] {
        let bytes = &self.source[..count * size_of::<u32>()];
        assert!(bytes.as_ptr().cast::<u32>().is_aligned());
        unsafe { slice::from_raw_parts(bytes.as_ptr().cast(), count) }
    }

    pub fn shapes(&self, count: usize) -> &'static [u8] {
        let colors = count * size_of::<u32>();
        &self.source[colors..colors + count]
    }
}
