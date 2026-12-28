type Point = (f64, f64);

const MAX_CONTOURS: usize = 32;
const TOUCHING: f64 = 1e-6;

#[derive(Clone, Copy)]
struct Contour {
    low: Point,
    high: Point,
    area: f64,
}

const EMPTY: Contour = Contour {
    low: (f64::INFINITY, f64::INFINITY),
    high: (f64::NEG_INFINITY, f64::NEG_INFINITY),
    area: 0.0,
};

impl Contour {
    fn meets(&self, other: &Contour) -> bool {
        self.low.0 < other.high.0 - TOUCHING
            && other.low.0 < self.high.0 - TOUCHING
            && self.low.1 < other.high.1 - TOUCHING
            && other.low.1 < self.high.1 - TOUCHING
    }

    fn holds(&self, other: &Contour) -> bool {
        self.low.0 <= other.low.0
            && self.low.1 <= other.low.1
            && self.high.0 >= other.high.0
            && self.high.1 >= other.high.1
    }

    fn may_overlap(&self, other: &Contour) -> bool {
        if !self.meets(other) {
            return false;
        }
        let nested = self.holds(other) || other.holds(self);
        !nested || self.area * other.area > 0.0
    }
}

pub struct Contours {
    items: [Contour; MAX_CONTOURS],
    count: usize,
    open: Contour,
}

impl Contours {
    pub fn new() -> Self {
        Self {
            items: [EMPTY; MAX_CONTOURS],
            count: 0,
            open: EMPTY,
        }
    }

    pub fn add_line(&mut self, from: Point, to: Point) {
        let open = &mut self.open;
        open.area += from.0 * to.1 - to.0 * from.1;
        for point in [from, to] {
            open.low = (open.low.0.min(point.0), open.low.1.min(point.1));
            open.high = (open.high.0.max(point.0), open.high.1.max(point.1));
        }
    }

    pub fn finish(&mut self) -> bool {
        let contour = core::mem::replace(&mut self.open, EMPTY);
        if contour.area == 0.0 {
            return true;
        }
        if self.count == MAX_CONTOURS {
            return false;
        }
        let known = &self.items[..self.count];
        if known.iter().any(|other| other.may_overlap(&contour)) {
            return false;
        }
        self.items[self.count] = contour;
        self.count += 1;
        true
    }
}
