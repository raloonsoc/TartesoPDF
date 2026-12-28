const STRIPE_SHIFT: i32 = 4;

pub struct Stripes {
    pub index: i32,
    pub count: i32,
    pub offset: i32,
}

impl Stripes {
    pub fn paints(&self, row: i32) -> bool {
        self.count <= 1 || ((row + self.offset) >> STRIPE_SHIFT) % self.count == self.index
    }
}
