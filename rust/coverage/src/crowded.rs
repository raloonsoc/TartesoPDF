use crate::band::Bands;
use crate::cells::End;
use crate::charge;
use crate::float::whole_above;
use crate::table::Table;

pub const MIN_CROWD: usize = 2048;
const MAX_FINE_CROWD: usize = 262_144;
const SAMPLES: f64 = 8.0;
const FINE_SAMPLES: f64 = 16.0;
const EVEN_CENTER: f64 = 0.5;
const MAX_BREAKS: usize = 256;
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
                self.add_lines(bands, SAMPLES, uneven_center);
            } else {
                self.add_lines(bands, FINE_SAMPLES, |_| EVEN_CENTER);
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

    fn add_lines(&self, bands: &Bands, samples: f64, center: impl Fn(f64) -> f64) {
        let height = 1.0 / samples;
        for sample in 0..samples as usize {
            let sample = sample as f64;
            self.add_line(bands, sample * height, height, center(sample));
        }
    }

    #[inline(never)]
    fn collect_breaks(&self, bands: &Bands) -> Option<usize> {
        charge(self.edge_count as i32);
        let breaks = bands.splits;
        breaks.set(0, self.top);
        let mut count = 1;
        for index in 0..self.edge_count {
            let edge = self.edges.get(index) as usize;
            for y in [bands.edges.y0.get(edge), bands.edges.y1.get(edge)] {
                let inside = y > self.top && y < self.top + 1.0;
                if !inside {
                    continue;
                }
                let place = first_not_below(&breaks, count, y);
                if place < count && breaks.get(place) == y {
                    continue;
                }
                if count >= MAX_BREAKS {
                    return None;
                }
                for index in (place..count).rev() {
                    breaks.set(index + 1, breaks.get(index));
                }
                breaks.set(place, y);
                count += 1;
            }
        }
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

fn uneven_center(sample: f64) -> f64 {
    (sample + EVEN_CENTER) / SAMPLES
}

fn first_not_below(breaks: &Table<f64>, count: usize, y: f64) -> usize {
    let (mut low, mut high) = (0, count);
    while low < high {
        let middle = (low + high) / 2;
        if breaks.get(middle) < y {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    low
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
