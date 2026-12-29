const PAST_END: u8 = 0xff;

pub struct RawBits<'a> {
    data: &'a [u8],
    position: usize,
    buffer: u8,
    count: u32,
}

impl<'a> RawBits<'a> {
    pub fn new(data: &'a [u8]) -> Self {
        Self {
            data,
            position: 0,
            buffer: 0,
            count: 0,
        }
    }

    pub fn next(&mut self) -> u32 {
        if self.count == 0 {
            self.count = if self.buffer == 0xff { 7 } else { 8 };
            self.buffer = self.data.get(self.position).copied().unwrap_or(PAST_END);
            self.position += 1;
        }
        self.count -= 1;
        u32::from(self.buffer >> self.count) & 1
    }
}
