use crate::layout::{MAX_LANES, MEMO_ADDRESS, SCRATCH_ADDRESS, slice_at_mut};
use crate::operation::Operation;

const TABLES: usize = 4;
const ENTRY_BITS: u32 = 8;
const ENTRIES: usize = 1 << ENTRY_BITS;
const UNUSED_KEY: u64 = u64::MAX;
const PENDING: u64 = 0xfffc_0000_0000_0000;
const HASH_MULTIPLIER: u32 = 0x9e37_79b1;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    safe fn evaluate(operation: u32, address: u32, count: u32);
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Entry {
    key: u64,
    result: u64,
}

fn entries() -> &'static mut [Entry] {
    slice_at_mut(MEMO_ADDRESS as u32, TABLES * ENTRIES)
}

fn scratch() -> &'static mut [f64] {
    slice_at_mut(SCRATCH_ADDRESS as u32, MAX_LANES * 2)
}

pub fn reset() {
    entries().fill(Entry {
        key: UNUSED_KEY,
        result: 0,
    });
}

fn slot_of(key: u64) -> usize {
    let folded = key as u32 ^ (key >> 32) as u32;
    (folded.wrapping_mul(HASH_MULTIPLIER) >> (u32::BITS - ENTRY_BITS)) as usize
}

pub fn unary(
    operation: Operation,
    target: *mut f64,
    source: *const f64,
    step: usize,
    lanes: usize,
) {
    let table = operation as usize - Operation::Sin as usize;
    let entries = &mut entries()[table * ENTRIES..(table + 1) * ENTRIES];
    let arguments = scratch();
    let mut missing = 0;
    for lane in 0..lanes {
        let key = unsafe { *source.add(lane * step) }.to_bits();
        let entry = &mut entries[slot_of(key)];
        if entry.key != key {
            arguments[missing] = f64::from_bits(key);
            *entry = Entry {
                key,
                result: PENDING | missing as u64,
            };
            missing += 1;
        }
        unsafe { *target.add(lane) = f64::from_bits(entry.result) };
    }
    if missing == 0 {
        return;
    }
    evaluate(operation as u32, SCRATCH_ADDRESS as u32, missing as u32);
    for entry in entries.iter_mut() {
        entry.result = settled(entry.result, arguments);
    }
    for lane in 0..lanes {
        unsafe {
            let value = target.add(lane).cast::<u64>();
            *value = settled(*value, arguments);
        }
    }
}

fn settled(bits: u64, results: &[f64]) -> u64 {
    if bits & PENDING != PENDING {
        return bits;
    }
    results[(bits & !PENDING) as usize % results.len()].to_bits()
}

pub fn binary(
    operation: Operation,
    target: *mut f64,
    (left, left_step): (*const f64, usize),
    (right, right_step): (*const f64, usize),
    lanes: usize,
) {
    let arguments = scratch();
    for (lane, pair) in arguments.chunks_exact_mut(2).take(lanes).enumerate() {
        pair[0] = unsafe { *left.add(lane * left_step) };
        pair[1] = unsafe { *right.add(lane * right_step) };
    }
    evaluate(operation as u32, SCRATCH_ADDRESS as u32, lanes as u32);
    for (lane, value) in arguments.iter().take(lanes).enumerate() {
        unsafe { *target.add(lane) = *value };
    }
}
