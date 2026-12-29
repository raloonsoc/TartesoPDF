const PROBABILITIES: [u16; 47] = [
    0x5601, 0x3401, 0x1801, 0x0ac1, 0x0521, 0x0221, 0x5601, 0x5401, 0x4801, 0x3801, 0x3001, 0x2401,
    0x1c01, 0x1601, 0x5601, 0x5401, 0x5101, 0x4801, 0x3801, 0x3401, 0x3001, 0x2801, 0x2401, 0x2201,
    0x1c01, 0x1801, 0x1601, 0x1401, 0x1201, 0x1101, 0x0ac1, 0x09c1, 0x08a1, 0x0521, 0x0441, 0x02a1,
    0x0221, 0x0141, 0x0111, 0x0085, 0x0049, 0x0025, 0x0015, 0x0009, 0x0005, 0x0001, 0x5601,
];
const NEXT_LIKELY: [u8; 47] = [
    1, 2, 3, 4, 5, 38, 7, 8, 9, 10, 11, 12, 13, 29, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 45, 46,
];
const NEXT_UNLIKELY: [u8; 47] = [
    1, 6, 9, 12, 29, 33, 6, 14, 14, 14, 17, 18, 20, 21, 14, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22,
    23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 46,
];
const PAST_END: u8 = 0xff;
const LAST_STUFFED: u8 = 0x8f;
const NORMALIZED: u32 = 0x8000;

#[derive(Clone, Copy)]
struct State {
    probability: u16,
    likely: u8,
    unlikely: u8,
}

static STATES: [State; 256] = states();

const fn states() -> [State; 256] {
    let mut table = [State {
        probability: 0x5601,
        likely: 0,
        unlikely: 0,
    }; 256];
    let mut state = 0;
    while state < 2 * PROBABILITIES.len() {
        let index = state >> 1;
        let symbol = (state & 1) as u8;
        let flip = matches!(index, 0 | 6 | 14) as u8;
        table[state] = State {
            probability: PROBABILITIES[index],
            likely: (NEXT_LIKELY[index] << 1) | symbol,
            unlikely: (NEXT_UNLIKELY[index] << 1) | (symbol ^ flip),
        };
        state += 1;
    }
    table
}

pub struct Arithmetic<'a> {
    data: &'a [u8],
    position: usize,
    chunk: u32,
    interval: u32,
    shifts: u32,
}

impl<'a> Arithmetic<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        let mut decoder = Self {
            data,
            position: 0,
            chunk: 0,
            interval: NORMALIZED,
            shifts: 0,
        };
        decoder.chunk = u32::from(decoder.byte(0)) << 16;
        decoder.read_byte();
        decoder.chunk <<= 7;
        decoder.shifts -= 7;
        decoder
    }

    #[inline(always)]
    pub fn decode(&mut self, context: &mut u8) -> u32 {
        let state = STATES[*context as usize];
        let symbol = u32::from(*context & 1);
        let probability = u32::from(state.probability);
        let mut interval = self.interval - probability;
        let exchanged;
        if self.chunk >> 16 < probability {
            exchanged = interval >= probability;
            interval = probability;
        } else {
            self.chunk -= probability << 16;
            if interval & NORMALIZED != 0 {
                self.interval = interval;
                return symbol;
            }
            exchanged = interval < probability;
        }
        *context = if exchanged {
            state.unlikely
        } else {
            state.likely
        };
        self.normalize(interval);
        symbol ^ u32::from(exchanged)
    }

    #[inline(always)]
    fn normalize(&mut self, interval: u32) {
        let mut remaining = interval.leading_zeros() - 16;
        self.interval = interval << remaining;
        while remaining > self.shifts {
            self.chunk <<= self.shifts;
            remaining -= self.shifts;
            self.read_byte();
        }
        self.chunk <<= remaining;
        self.shifts -= remaining;
    }

    fn byte(&self, position: usize) -> u8 {
        self.data.get(position).copied().unwrap_or(PAST_END)
    }

    fn read_byte(&mut self) {
        let next = self.byte(self.position + 1);
        if self.byte(self.position) != 0xff {
            self.position += 1;
            self.chunk = self.chunk.wrapping_add(u32::from(next) << 8);
            self.shifts = 8;
        } else if next > LAST_STUFFED {
            self.chunk = self.chunk.wrapping_add(0xff00);
            self.shifts = 8;
        } else {
            self.position += 1;
            self.chunk = self.chunk.wrapping_add(u32::from(next) << 9);
            self.shifts = 7;
        }
    }
}
