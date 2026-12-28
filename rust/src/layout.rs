use core::slice;

pub const MAX_VERBS: usize = 1024;
pub const MAX_COORDINATES: usize = MAX_VERBS * 6;
pub const MAX_CELLS: usize = 1 << 16;

const VERBS_ADDRESS: usize = 128 * 1024;
const POINTS_ADDRESS: usize = VERBS_ADDRESS + MAX_VERBS;
const CELLS_ADDRESS: usize = POINTS_ADDRESS + MAX_COORDINATES * 8;
const MASK_ADDRESS: usize = 448 * 1024;
const SURFACE_ADDRESS: usize = 704 * 1024;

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
