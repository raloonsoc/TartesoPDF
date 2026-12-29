use crate::codes::WholeCodes;
use core::slice;

pub const MAX_COMPONENTS: usize = 4;
pub const LOOKUP_BITS: u32 = 9;
pub const LOOKUP_SIZE: usize = 1 << LOOKUP_BITS;
pub const CODE_LENGTHS: usize = 17;
pub const SYMBOLS: usize = 256;
pub const BLOCK_AREA: usize = 64;

const SCAN_ADDRESS: usize = 128 * 1024;
const STATE_ADDRESS: usize = SCAN_ADDRESS + 1024;
const HUFFMAN_ADDRESS: usize = SCAN_ADDRESS + 2048;
const QUANTIZATION_ADDRESS: usize = SCAN_ADDRESS + 32 * 1024;
const WHOLE_CODES_ADDRESS: usize = SCAN_ADDRESS + 40 * 1024;
const PLANES_ADDRESS: usize = 192 * 1024;
pub const TABLES: usize = 4;

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Component {
    pub horizontal: u32,
    pub vertical: u32,
    pub blocks_wide: u32,
    pub plane: u32,
    pub dc_table: u32,
    pub ac_table: u32,
    pub quantization: u32,
    pub points_across: u32,
    pub points_down: u32,
}

#[repr(C)]
pub struct Scan {
    pub data: u32,
    pub data_length: u32,
    pub mcu_columns: u32,
    pub restart_interval: u32,
    pub component_count: u32,
    pub components: [Component; MAX_COMPONENTS],
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct State {
    pub position: u32,
    pub mcu_index: u32,
    pub bits: u64,
    pub bit_count: u32,
    pub predictors: [i32; MAX_COMPONENTS],
}

#[repr(C)]
pub struct Huffman {
    pub min_code: [i32; CODE_LENGTHS],
    pub max_code: [i32; CODE_LENGTHS],
    pub value_index: [i32; CODE_LENGTHS],
    pub symbol_count: u32,
    pub lookup: [u16; LOOKUP_SIZE],
    pub symbols: [u8; SYMBOLS],
}

const _: () = assert!(size_of::<Scan>() <= STATE_ADDRESS - SCAN_ADDRESS);
const _: () = assert!(size_of::<State>() <= HUFFMAN_ADDRESS - STATE_ADDRESS);
const _: () = assert!(size_of::<Huffman>() * TABLES * 2 <= QUANTIZATION_ADDRESS - HUFFMAN_ADDRESS);

const _: () =
    assert!(QUANTIZATION_ADDRESS + TABLES * size_of::<[u16; BLOCK_AREA]>() <= WHOLE_CODES_ADDRESS);
const _: () = assert!(WHOLE_CODES_ADDRESS + TABLES * size_of::<WholeCodes>() <= PLANES_ADDRESS);

pub fn scan() -> &'static Scan {
    unsafe { &*(SCAN_ADDRESS as *const Scan) }
}

pub fn state() -> State {
    unsafe { *(STATE_ADDRESS as *const State) }
}

pub fn store_state(state: State) {
    unsafe { *(STATE_ADDRESS as *mut State) = state }
}

pub fn huffman(index: u32) -> &'static Huffman {
    assert!((index as usize) < TABLES * 2);
    unsafe { &*(HUFFMAN_ADDRESS as *const Huffman).add(index as usize) }
}

fn whole_codes_of(ac_table: u32) -> *mut WholeCodes {
    let index = ac_table as usize - TABLES;
    assert!(index < TABLES);
    unsafe { (WHOLE_CODES_ADDRESS as *mut WholeCodes).add(index) }
}

pub fn whole_codes(ac_table: u32) -> &'static WholeCodes {
    unsafe { &*whole_codes_of(ac_table) }
}

pub fn store_whole_codes(ac_table: u32, codes: WholeCodes) {
    unsafe { *whole_codes_of(ac_table) = codes }
}

pub fn quantization(index: u32) -> &'static [u16; BLOCK_AREA] {
    assert!((index as usize) < TABLES);
    unsafe { &*(QUANTIZATION_ADDRESS as *const [u16; BLOCK_AREA]).add(index as usize) }
}

fn check(address: usize, length: usize) {
    let end = address.checked_add(length);
    let limit = core::arch::wasm32::memory_size(0) * 65536;
    assert!(address >= SCAN_ADDRESS && end.is_some_and(|end| end <= limit));
}

pub fn bytes(address: usize, length: usize) -> &'static [u8] {
    check(address, length);
    unsafe { slice::from_raw_parts(address as *const u8, length) }
}

pub fn bytes_mut(address: usize, length: usize) -> &'static mut [u8] {
    check(address, length);
    unsafe { slice::from_raw_parts_mut(address as *mut u8, length) }
}
