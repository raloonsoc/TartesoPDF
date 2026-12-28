use crate::image::Span;
use core::arch::wasm32::v128;
use core::slice;

pub const MAX_VERBS: usize = 1024;
pub const MAX_COORDINATES: usize = MAX_VERBS * 6;
pub const MAX_CELLS: usize = 1 << 16;
pub const MIN_COVERAGE: f32 = 1e-4;
pub const SOURCE_PADDING: usize = 4;

const VERBS_ADDRESS: usize = 128 * 1024;
const POINTS_ADDRESS: usize = VERBS_ADDRESS + MAX_VERBS;
const CELLS_ADDRESS: usize = POINTS_ADDRESS + MAX_COORDINATES * 8;
const MASK_ADDRESS: usize = 448 * 1024;
const SURFACE_ADDRESS: usize = 704 * 1024;
const IMAGE_ADDRESS: usize = 192 * 1024;
const IMAGE_CELL_BYTES: usize = 3 * size_of::<v128>() + size_of::<Span>() + size_of::<f32>();

const _: () = assert!(CELLS_ADDRESS + MAX_CELLS * 4 <= MASK_ADDRESS);
const _: () = assert!(MASK_ADDRESS + MAX_CELLS * 4 <= SURFACE_ADDRESS);

pub fn verbs(count: usize) -> &'static [u8] {
    assert!(count <= MAX_VERBS);
    unsafe { slice::from_raw_parts(VERBS_ADDRESS as *const u8, count) }
}

pub fn points(count: usize) -> &'static [f64] {
    assert!(count <= MAX_COORDINATES);
    unsafe { slice::from_raw_parts(POINTS_ADDRESS as *const f64, count) }
}

pub fn cells(count: usize) -> &'static mut [f32] {
    assert!(count <= MAX_CELLS);
    unsafe { slice::from_raw_parts_mut(CELLS_ADDRESS as *mut f32, count) }
}

pub fn mask(count: usize) -> &'static [f32] {
    assert!(count <= MAX_CELLS);
    unsafe { slice::from_raw_parts(MASK_ADDRESS as *const f32, count) }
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

pub fn row_bytes(count: usize) -> &'static [u32] {
    let lines = image_lines(count, count * size_of::<u32>());
    unsafe { slice::from_raw_parts(lines.source.as_ptr().cast(), count) }
}

pub fn row_shapes(count: usize) -> &'static [u8] {
    let colors = count * size_of::<u32>();
    &image_lines(count, colors + count).source[colors..colors + count]
}
