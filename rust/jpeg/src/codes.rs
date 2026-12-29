use crate::layout::{Huffman, LOOKUP_BITS, LOOKUP_SIZE};

const SIZE_BITS: u32 = 4;
const SIZE_MASK: u32 = (1 << SIZE_BITS) - 1;
const LENGTH_SHIFT: u32 = 8;
const ADVANCE_SHIFT: u32 = 8;
const VALUE_SHIFT: u32 = 16;
const FIELD_MASK: i32 = 0xff;
const END_OF_BLOCK: u32 = 0;

pub type WholeCodes = [WholeCode; LOOKUP_SIZE];

#[repr(transparent)]
#[derive(Clone, Copy)]
pub struct WholeCode(i32);

impl WholeCode {
    const UNKNOWN: Self = Self(0);

    fn new(value: i32, advance: u32, bits: u32) -> Self {
        Self(value << VALUE_SHIFT | (advance << ADVANCE_SHIFT | bits) as i32)
    }

    fn read(window: u32, entry: u32) -> Self {
        let length = entry >> LENGTH_SHIFT;
        let symbol = entry & FIELD_MASK as u32;
        let size = symbol & SIZE_MASK;
        let bits = length + size;
        if length == 0 || bits > LOOKUP_BITS || (size == 0 && symbol != END_OF_BLOCK) {
            return Self::UNKNOWN;
        }
        if symbol == END_OF_BLOCK {
            return Self::new(0, 0, bits);
        }
        let raw = window >> (LOOKUP_BITS - bits) & ((1 << size) - 1);
        Self::new(signed(raw, size), (symbol >> SIZE_BITS) + 1, bits)
    }

    #[inline(always)]
    pub fn is_known(self) -> bool {
        self.0 != 0
    }

    #[inline(always)]
    pub fn bits(self) -> u32 {
        (self.0 & FIELD_MASK) as u32
    }

    #[inline(always)]
    pub fn advance(self) -> usize {
        (self.0 >> ADVANCE_SHIFT & FIELD_MASK) as usize
    }

    #[inline(always)]
    pub fn value(self) -> i32 {
        self.0 >> VALUE_SHIFT
    }
}

#[inline(always)]
pub fn signed(raw: u32, size: u32) -> i32 {
    let value = raw as i32;
    if value >= 1 << (size - 1) {
        value
    } else {
        value - (1 << size) + 1
    }
}

pub fn list_whole_codes(table: &Huffman, codes: &mut WholeCodes) {
    for (window, (code, entry)) in codes.iter_mut().zip(table.lookup).enumerate() {
        *code = WholeCode::read(window as u32, u32::from(entry));
    }
}
