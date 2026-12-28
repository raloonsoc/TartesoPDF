use core::slice;

pub const NODES: usize = 9;
pub const NODE_COUNT: usize = NODES * NODES * NODES * NODES;
pub const MAX_PIXELS: usize = 1 << 14;
pub const INKS: usize = 4;
pub const CHANNELS: usize = 3;

const LATTICE_ADDRESS: usize = 128 * 1024;
const INPUT_ADDRESS: usize = 192 * 1024;
const OUTPUT_ADDRESS: usize = INPUT_ADDRESS + MAX_PIXELS * INKS;
const OUTPUT_BYTES: usize = MAX_PIXELS * CHANNELS;
const RECENT_ADDRESS: usize = OUTPUT_ADDRESS + MAX_PIXELS * INKS;
const RECENT_BITS: u32 = 15;
const RECENT_COUNT: usize = 1 << RECENT_BITS;
const HASH_FACTOR: u32 = 0x9e37_79b1;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Node {
    pub channels: [u16; CHANNELS],
    pub ready: u16,
}

const _: () = assert!(size_of::<Node>() * NODE_COUNT <= INPUT_ADDRESS - LATTICE_ADDRESS);

pub fn node(index: usize) -> *const Node {
    assert!(index < NODE_COUNT);
    unsafe { (LATTICE_ADDRESS as *const Node).add(index) }
}

fn check(end: usize) {
    assert!(end <= core::arch::wasm32::memory_size(0) * 65536);
}

pub fn input(pixels: usize) -> &'static [[u8; INKS]] {
    assert!(pixels <= MAX_PIXELS);
    check(OUTPUT_ADDRESS);
    unsafe { slice::from_raw_parts(INPUT_ADDRESS as *const [u8; INKS], pixels) }
}

pub fn output(pixels: usize) -> &'static mut [[u8; CHANNELS]] {
    assert!(pixels <= MAX_PIXELS);
    check(OUTPUT_ADDRESS + OUTPUT_BYTES);
    unsafe { slice::from_raw_parts_mut(OUTPUT_ADDRESS as *mut [u8; CHANNELS], pixels) }
}

#[derive(Clone, Copy)]
pub struct Recent {
    pub inks: u32,
    pub color: u32,
}

pub fn recent(inks: u32) -> *mut Recent {
    let slot = inks.wrapping_mul(HASH_FACTOR) >> (32 - RECENT_BITS);
    unsafe { (RECENT_ADDRESS as *mut Recent).add(slot as usize) }
}

pub fn check_recent() {
    check(RECENT_ADDRESS + RECENT_COUNT * size_of::<Recent>());
}
