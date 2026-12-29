use core::slice;

pub const PROGRAM_ADDRESS: usize = 128 * 1024;
pub const MEMO_ADDRESS: usize = PROGRAM_ADDRESS + 1024;
pub const SCRATCH_ADDRESS: usize = MEMO_ADDRESS + 32 * 1024;
pub const MAX_LANES: usize = 1024;

#[repr(C)]
pub struct Program {
    pub instructions: u32,
    pub instruction_count: u32,
    pub records: u32,
    pub record_stride: u32,
    pub inputs: u32,
    pub input_count: u32,
    pub outputs: u32,
    pub output_count: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Instruction {
    pub operation: u16,
    pub constants: u16,
    pub target: u32,
    pub left: u32,
    pub right: u32,
    pub extra: u32,
}

#[repr(C)]
#[derive(Clone, Copy)]
pub struct Port {
    pub address: u32,
    pub step: u32,
    pub offset: u32,
}

pub fn program() -> &'static Program {
    unsafe { &*(PROGRAM_ADDRESS as *const Program) }
}

pub fn slice_at<T>(address: u32, count: usize) -> &'static [T] {
    check(address as usize, count * size_of::<T>());
    unsafe { slice::from_raw_parts(address as usize as *const T, count) }
}

pub fn slice_at_mut<T>(address: u32, count: usize) -> &'static mut [T] {
    check(address as usize, count * size_of::<T>());
    unsafe { slice::from_raw_parts_mut(address as usize as *mut T, count) }
}

fn check(address: usize, bytes: usize) {
    let limit = core::arch::wasm32::memory_size(0) * 65536;
    let end = address.checked_add(bytes);
    assert!(address >= PROGRAM_ADDRESS && end.is_some_and(|end| end <= limit));
}
