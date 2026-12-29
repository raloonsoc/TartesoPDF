use crate::block::Block;
use core::slice;

const BLOCK_ADDRESS: usize = 128 * 1024;
const INPUT_ADDRESS: usize = 192 * 1024;
const INPUT_BYTES: usize = 1024 * 1024;
const SAMPLES_ADDRESS: usize = INPUT_ADDRESS + INPUT_BYTES;

const _: () = assert!(size_of::<Block>() <= INPUT_ADDRESS - BLOCK_ADDRESS);

pub fn block() -> &'static mut Block {
    unsafe { &mut *(BLOCK_ADDRESS as *mut Block) }
}

pub fn input(length: usize) -> &'static [u8] {
    assert!(length <= INPUT_BYTES);
    unsafe { slice::from_raw_parts(INPUT_ADDRESS as *const u8, length) }
}

pub fn output() -> &'static mut [u8] {
    unsafe { slice::from_raw_parts_mut(INPUT_ADDRESS as *mut u8, INPUT_BYTES) }
}

fn check(address: usize, length: usize) {
    let limit = core::arch::wasm32::memory_size(0) * 65536;
    let end = length
        .checked_mul(4)
        .and_then(|bytes| bytes.checked_add(address));
    assert!(address >= SAMPLES_ADDRESS && address.is_multiple_of(4));
    assert!(end.is_some_and(|end| end <= limit));
}

pub fn integers(address: usize, length: usize) -> &'static mut [i32] {
    check(address, length);
    unsafe { slice::from_raw_parts_mut(address as *mut i32, length) }
}

pub fn read_integers(address: usize, length: usize) -> &'static [i32] {
    check(address, length);
    unsafe { slice::from_raw_parts(address as *const i32, length) }
}

pub fn read_floats(address: usize, length: usize) -> &'static [f32] {
    check(address, length);
    unsafe { slice::from_raw_parts(address as *const f32, length) }
}

pub fn floats(address: usize, length: usize) -> &'static mut [f32] {
    check(address, length);
    unsafe { slice::from_raw_parts_mut(address as *mut f32, length) }
}
