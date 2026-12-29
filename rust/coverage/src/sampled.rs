use crate::band::Bands;
use crate::cells::End;
use crate::charge;
use crate::float::whole_above;
use crate::sort::sort;
use crate::table::Table;

const ROW_SAMPLES: f64 = 16.0;
const MAX_ROW_BREAKS: usize = 32;

pub struct SampledRow {
    pub edges: Table<u32>,
    pub edge_count: usize,
    pub event_y: Table<f64>,
    pub event_count: usize,
    pub top: f64,
    pub outside: i32,
}

impl SampledRow {
    #[inline(never)]
    pub fn add(&self, bands: &Bands) {
        let breaks = self.collect_breaks(bands.splits);
        bands.splits.set(breaks, self.top + 1.0);
        for band in 0..breaks {
            let from = bands.splits.get(band);
            let to = bands.splits.get(band + 1);
            let samples = whole_above((to - from) * ROW_SAMPLES);
            let height = (to - from) / f64::from(samples);
            let first = from - self.top;
            for sample in 0..samples {
                let start = first + f64::from(sample) * height;
                self.add_line(bands, start, height);
            }
        }
    }

    fn collect_breaks(&self, breaks: Table<f64>) -> usize {
        breaks.set(0, self.top);
        let mut count = 1;
        for index in 0..self.event_count {
            let y = self.event_y.get(index);
            if (0..count).any(|known| breaks.get(known) == y) {
                continue;
            }
            if count >= MAX_ROW_BREAKS {
                return 1;
            }
            breaks.set(count, y);
            count += 1;
        }
        sort(&breaks, count);
        count
    }

    fn add_line(&self, bands: &Bands, start: f64, height: f64) {
        let center = self.top + (start + height * 0.5);
        let mut count = 0;
        for index in 0..self.edge_count {
            let edge = self.edges.get(index);
            let at = edge as usize;
            if bands.edges.y0.get(at) <= center && center < bands.edges.y1.get(at) {
                bands.ordered.set(count, edge);
                bands.keys.set(count, bands.edges.x_at(at, center));
                count += 1;
            }
        }
        if count == 0 {
            return;
        }
        charge(count as i32);
        bands.sort_ordered(count);
        bands.each_side(count, self.outside, |index, sign| {
            let x = bands.cells.clamp(bands.keys.get(index));
            let from = End { t: start, x };
            let to = End {
                t: start + height,
                x,
            };
            bands.cells.distribute(from, to, sign);
        });
    }
}
