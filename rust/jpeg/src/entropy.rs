use crate::codes::{WholeCode, WholeCodes, signed};
use crate::layout::{CODE_LENGTHS, Huffman, LOOKUP_BITS, LOOKUP_SIZE, State};

const MARKER: u8 = 0xff;
const STUFFED: u8 = 0x00;
const FIRST_RESTART: u8 = 0xd0;
const LAST_RESTART: u8 = 0xd7;
const REFILL_LIMIT: u32 = 56;
const ENOUGH_BITS: u32 = 32;
const LOWEST_BITS: u64 = 0x0101_0101_0101_0101;
const HIGHEST_BITS: u64 = LOWEST_BITS << 7;

pub struct Reader<'a> {
    data: &'a [u8],
    position: usize,
    bits: u64,
    count: u32,
}

impl<'a> Reader<'a> {
    pub fn new(data: &'a [u8], state: &State) -> Self {
        Self {
            data,
            position: state.position as usize,
            bits: state.bits,
            count: state.bit_count,
        }
    }

    pub fn store(&self, state: &mut State) {
        state.position = self.position as u32;
        state.bits = self.bits;
        state.bit_count = self.count;
    }

    #[inline(always)]
    pub fn detached(&self) -> Self {
        Self {
            data: self.data,
            position: self.position,
            bits: self.bits,
            count: self.count,
        }
    }

    #[inline(always)]
    pub fn resume(&mut self, ahead: &Self) {
        self.position = ahead.position;
        self.bits = ahead.bits;
        self.count = ahead.count;
    }

    #[inline(always)]
    fn refill(&mut self) {
        if self.count >= ENOUGH_BITS {
            return;
        }
        match self.data[self.position..].first_chunk() {
            Some(chunk) if !chunk_has_marker(chunk) => {
                let bytes = (u64::BITS - 1 - self.count) / 8;
                let bits = bytes * 8;
                let added = u64::from_be_bytes(*chunk) >> (u64::BITS - bits);
                self.bits = (self.bits << bits) | added;
                self.count += bits;
                self.position += bytes as usize;
            }
            _ => *self = self.detached().refilled_by_byte(),
        }
    }

    #[inline(never)]
    fn refilled_by_byte(mut self) -> Self {
        while self.count <= REFILL_LIMIT {
            let Some(&value) = self.data.get(self.position) else {
                break;
            };
            let mut next = self.position + 1;
            if value == MARKER {
                while self.data.get(next) == Some(&MARKER) {
                    next += 1;
                }
                if self.data.get(next) != Some(&STUFFED) {
                    break;
                }
                next += 1;
            }
            self.bits = (self.bits << 8) | u64::from(value);
            self.count += 8;
            self.position = next;
        }
        self
    }

    #[inline(always)]
    pub fn whole_coefficient(&mut self, table: &WholeCodes) -> Option<WholeCode> {
        self.refill();
        if self.count < LOOKUP_BITS {
            return None;
        }
        let code = table[self.window()];
        self.count -= code.bits();
        code.is_known().then_some(code)
    }

    #[inline(always)]
    fn window(&self) -> usize {
        (self.bits >> (self.count - LOOKUP_BITS)) as usize & (LOOKUP_SIZE - 1)
    }

    #[inline(always)]
    fn take(&mut self, count: u32) -> Option<u32> {
        if self.count < count {
            return None;
        }
        self.count -= count;
        Some((self.bits >> self.count) as u32 & ((1 << count) - 1))
    }

    #[inline(always)]
    pub fn symbol(&mut self, table: &Huffman) -> Option<u32> {
        self.refill();
        if self.count >= LOOKUP_BITS {
            let entry = u32::from(table.lookup[self.window()]);
            let length = entry >> 8;
            if length > 0 {
                self.count -= length;
                return Some(entry & 0xff);
            }
        }
        self.symbol_by_bit(table)
    }

    #[cold]
    #[inline(never)]
    fn symbol_by_bit(&mut self, table: &Huffman) -> Option<u32> {
        let mut code = 0;
        for length in 1..CODE_LENGTHS {
            code = (code << 1) | self.take(1)? as i32;
            let maximum = table.max_code[length];
            if maximum < 0 || code > maximum {
                continue;
            }
            let index = (table.value_index[length] + code - table.min_code[length]) as usize;
            if index >= table.symbol_count as usize {
                return None;
            }
            return table.symbols.get(index).map(|symbol| u32::from(*symbol));
        }
        None
    }

    #[inline(always)]
    pub fn extended(&mut self, category: u32) -> Option<i32> {
        if category == 0 {
            return Some(0);
        }
        Some(signed(self.take(category)?, category))
    }

    #[inline(never)]
    pub fn restart(&mut self) -> Option<()> {
        *self = self.detached().refilled_by_byte();
        if self.count >= 8 || self.data.get(self.position) != Some(&MARKER) {
            return None;
        }
        while self.data.get(self.position) == Some(&MARKER) {
            self.position += 1;
        }
        let marker = *self.data.get(self.position)?;
        if !(FIRST_RESTART..=LAST_RESTART).contains(&marker) {
            return None;
        }
        self.position += 1;
        self.bits = 0;
        self.count = 0;
        Some(())
    }
}

#[inline(always)]
fn chunk_has_marker(chunk: &[u8; size_of::<u64>()]) -> bool {
    let inverted = !u64::from_be_bytes(*chunk);
    inverted.wrapping_sub(LOWEST_BITS) & !inverted & HIGHEST_BITS != 0
}
