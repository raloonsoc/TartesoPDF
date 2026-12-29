use crate::band::Bands;
use crate::cells::End;
use crate::charge;
use crate::float::whole_above;
use crate::sort::sort;
use crate::table::Table;

pub const MIN_CROWD: usize = 2048;
const MAX_FINE_CROWD: usize = 16_384;
const SAMPLES: f64 = 8.0;
const FINE_SAMPLES: usize = 16;
const UNEVEN_CENTERS: [f64; SAMPLES as usize] = [
    0.0625, 0.5625, 0.3125, 0.8125, 0.1875, 0.6875, 0.4375, 0.9375,
];
const EVEN_CENTER: f64 = 0.5;
const MAX_BREAKS: usize = 32;
const DIGIT_BITS: u32 = 11;
const DIGITS: usize = 1 << DIGIT_BITS;
const DIGIT_MASK: u32 = DIGITS as u32 - 1;
const PLACE_BITS: u32 = 2 * DIGIT_BITS;
const FORWARD: u32 = 1;

pub struct CrowdedRow {
    pub edges: Table<u32>,
    pub edge_count: usize,
    pub top: f64,
}

struct Counts {
    low: [u32; DIGITS],
    high: [u32; DIGITS],
}

impl CrowdedRow {
    #[inline(never)]
    pub fn add(&self, bands: &Bands) {
        let Some(breaks) = self.collect_breaks(bands) else {
            if self.edge_count > MAX_FINE_CROWD {
                self.add_lines(bands, UNEVEN_CENTERS);
            } else {
                self.add_lines(bands, [EVEN_CENTER; FINE_SAMPLES]);
            }
            return;
        };
        bands.splits.set(breaks, self.top + 1.0);
        for band in 0..breaks {
            let from = bands.splits.get(band);
            let to = bands.splits.get(band + 1);
            let samples = whole_above((to - from) * SAMPLES);
            let height = (to - from) / f64::from(samples);
            for sample in 0..samples {
                let start = from - self.top + f64::from(sample) * height;
                self.add_line(bands, start, height, EVEN_CENTER);
            }
        }
    }

    fn add_lines<const COUNT: usize>(&self, bands: &Bands, centers: [f64; COUNT]) {
        let height = 1.0 / COUNT as f64;
        for (sample, center) in centers.into_iter().enumerate() {
            self.add_line(bands, sample as f64 * height, height, center);
        }
    }

    #[inline(never)]
    fn collect_breaks(&self, bands: &Bands) -> Option<usize> {
        let breaks = bands.splits;
        breaks.set(0, self.top);
        let mut count = 1;
        for index in 0..self.edge_count {
            let edge = self.edges.get(index) as usize;
            for y in [bands.edges.y0.get(edge), bands.edges.y1.get(edge)] {
                let inside = y > self.top && y < self.top + 1.0;
                if !inside || (0..count).any(|known| breaks.get(known) == y) {
                    continue;
                }
                if count >= MAX_BREAKS {
                    return None;
                }
                breaks.set(count, y);
                count += 1;
            }
        }
        sort(&breaks, count);
        Some(count)
    }

    fn add_line(&self, bands: &Bands, start: f64, height: f64, center: f64) {
        let mut counts = Counts {
            low: [0; DIGITS],
            high: [0; DIGITS],
        };
        let center = self.top + start + height * center;
        let scale = f64::from(1_u32 << PLACE_BITS) / (f64::from(bands.cells.width) + 1.0);
        let count = self.place(bands, center, scale, &mut counts);
        charge(count as i32);
        scatter(bands.ordered, bands.active, count, &mut counts.low, 1);
        scatter(
            bands.active,
            bands.ordered,
            count,
            &mut counts.high,
            1 + DIGIT_BITS,
        );
        self.sweep(bands, count, scale, start, height);
    }

    #[inline(always)]
    fn place(&self, bands: &Bands, center: f64, scale: f64, counts: &mut Counts) -> usize {
        let mut count = 0;
        for index in 0..self.edge_count {
            let edge = self.edges.get(index) as usize;
            if bands.edges.y0.get(edge) > center || center >= bands.edges.y1.get(edge) {
                continue;
            }
            let x = bands.cells.clamp(bands.edges.x_at(edge, center));
            let place = (x * scale) as u32;
            let forward = u32::from(bands.edges.direction.get(edge) > 0);
            bands.ordered.set(count, place << 1 | forward);
            counts.low[(place & DIGIT_MASK) as usize] += 1;
            counts.high[(place >> DIGIT_BITS & DIGIT_MASK) as usize] += 1;
            count += 1;
        }
        count
    }

    #[inline(always)]
    fn sweep(&self, bands: &Bands, count: usize, scale: f64, start: f64, height: f64) {
        let mut winding = 0;
        for index in 0..count {
            let item = bands.ordered.get(index);
            let before = winding;
            winding = bands.wound(winding, if item & FORWARD == 1 { 1 } else { -1 });
            if (before == 0) == (winding == 0) {
                continue;
            }
            let x = f64::from(item >> 1) / scale;
            let from = End { t: start, x };
            let to = End {
                t: start + height,
                x,
            };
            let sign = if before == 0 { 1.0 } else { -1.0 };
            bands.cells.distribute(from, to, sign);
        }
    }
}

#[inline(always)]
fn scatter(
    source: Table<u32>,
    target: Table<u32>,
    count: usize,
    counts: &mut [u32; DIGITS],
    shift: u32,
) {
    let mut next = 0;
    for place in counts.iter_mut() {
        next += core::mem::replace(place, next);
    }
    for index in 0..count {
        let item = source.get(index);
        let place = &mut counts[(item >> shift & DIGIT_MASK) as usize];
        target.set(*place as usize, item);
        *place += 1;
    }
}
