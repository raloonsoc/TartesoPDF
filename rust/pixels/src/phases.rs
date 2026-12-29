use crate::footprint::{Footprint, Source, Step};
use crate::layout::{self, SOURCE_PADDING};

const OPAQUE_CHANNELS: usize = 3;
const MAX_PHASES: usize = 128;
const WHOLE: u16 = 1 << 13;
const FIELD: u64 = (1 << 21) - 1;
const SECOND_FIELD: u32 = 21;
const THIRD_FIELD: u32 = 42;
const MIN_AREA: f32 = 1.0;
const SPARE_CELLS: usize = 2;
const MAX_CELLS: usize = 1 << 12;
const SETTLE_ROUNDS: usize = 4;
const SCATTER: u32 = 0x9e37_79b1;
const READY: u8 = 1;
pub const PENDING: f32 = -1.0;

static mut GRID: Option<Grid> = None;

#[derive(Clone, Copy)]
struct Axis {
    cells: usize,
    first: [i32; MAX_PHASES],
}

struct Grid {
    step: Step,
    footprint: Footprint,
    per_axis: usize,
    columns: Axis,
    rows: Axis,
}

struct Place {
    whole: i32,
    phase: usize,
}

impl Axis {
    fn new(low: f64, high: f64) -> Self {
        Self {
            cells: ((high - low) as usize).saturating_add(SPARE_CELLS),
            first: [0; MAX_PHASES],
        }
    }

    fn place(&mut self, low: f64, per_axis: usize) {
        for (phase, first) in self.first[..per_axis].iter_mut().enumerate() {
            *first = whole_below(centre(phase, per_axis) + low);
        }
    }
}

impl Grid {
    fn new(step: &Step) -> Option<Self> {
        let footprint = Footprint::new(step);
        if footprint.area.abs() < MIN_AREA {
            return None;
        }
        let mut columns = Axis::new(footprint.low_x, footprint.high_x);
        let mut rows = Axis::new(footprint.low_y, footprint.high_y);
        let cells = columns
            .cells
            .checked_mul(rows.cells)
            .filter(|cells| *cells <= MAX_CELLS)?;
        let bytes = cells.checked_mul(size_of::<u16>())?.checked_add(1)?;
        let mut per_axis = MAX_PHASES;
        let most = layout::PHASE_BYTES / bytes;
        while per_axis * per_axis > most {
            per_axis -= 1;
        }
        if per_axis == 0 {
            return None;
        }
        columns.place(footprint.low_x, per_axis);
        rows.place(footprint.low_y, per_axis);
        layout::phase_marks(per_axis * per_axis).fill(0);
        Some(Self {
            step: *step,
            footprint,
            per_axis,
            columns,
            rows,
        })
    }

    #[inline(always)]
    fn place(&self, position: f64) -> Place {
        let whole = whole_below(position);
        let within = (position - f64::from(whole)) * self.per_axis as f64;
        Place {
            whole,
            phase: (within as usize).min(self.per_axis - 1),
        }
    }

    #[inline(always)]
    fn weights(&self, column: usize, row: usize) -> &'static [u16] {
        let phases = self.per_axis * self.per_axis;
        let phase = row * self.per_axis + column;
        let cells = self.columns.cells * self.rows.cells;
        let weights = layout::phase_weights(phases, phase * cells, cells);
        let mark = &mut layout::phase_marks(phases)[phase];
        if *mark != READY {
            self.weigh(column, row, weights);
            *mark = READY;
        }
        weights
    }

    #[inline(never)]
    fn weigh(&self, column: usize, row: usize, weights: &mut [u16]) {
        let u = centre(column, self.per_axis) - f64::from(self.columns.first[column]);
        let v = centre(row, self.per_axis) - f64::from(self.rows.first[row]);
        let columns = self.columns.cells;
        let whole = self.footprint.area.abs();
        let mut left = i32::from(WHOLE);
        let mut heaviest = 0;
        for index in 0..weights.len() {
            let (column, row) = (index % columns, index / columns);
            let share = self.footprint.cell_area(u, v, column, row) / whole;
            let share = f64::from(share * f32::from(WHOLE)) + scattered(index);
            weights[index] = share as u16;
            left -= i32::from(weights[index]);
            if weights[index] > weights[heaviest] {
                heaviest = index;
            }
        }
        settle(weights, left, heaviest);
    }
}

fn scattered(index: usize) -> f64 {
    let mixed = (index as u32 + 1).wrapping_mul(SCATTER);
    let mixed = (mixed ^ mixed >> 15).wrapping_mul(SCATTER);
    f64::from(mixed ^ mixed >> 13) / (f64::from(u32::MAX) + 1.0)
}

fn settle(weights: &mut [u16], mut left: i32, heaviest: usize) {
    let count = weights.len();
    for index in 0..count * SETTLE_ROUNDS {
        if left == 0 {
            return;
        }
        let weight = &mut weights[(scattered(index) * count as f64) as usize];
        if *weight > 0 {
            let change = left.signum();
            *weight = (i32::from(*weight) + change) as u16;
            left -= change;
        }
    }
    let weight = &mut weights[heaviest];
    *weight = (i32::from(*weight) + left).clamp(0, i32::from(WHOLE)) as u16;
}

fn centre(phase: usize, per_axis: usize) -> f64 {
    (phase as f64 + 0.5) / per_axis as f64
}

#[inline(always)]
fn whole_below(value: f64) -> i32 {
    let whole = value as i32;
    whole - i32::from(f64::from(whole) > value)
}

#[inline(never)]
fn grid(step: &Step) -> Option<&'static Grid> {
    let place = &raw mut GRID;
    let grid = unsafe { &mut *place };
    if grid.as_ref().is_none_or(|grid| grid.step != *step) {
        *grid = Grid::new(step);
    }
    grid.as_ref()
}

#[inline(never)]
pub fn average_inside(
    outputs: &mut [[f32; 4]],
    weights: &mut [f32],
    source: &Source,
    step: &Step,
    u: f64,
    v: f64,
) {
    let grid = if source.channels == OPAQUE_CHANNELS {
        grid(step)
    } else {
        None
    };
    let Some(grid) = grid else {
        weights.fill(PENDING);
        return;
    };
    for (index, (output, weight)) in outputs.iter_mut().zip(weights).enumerate() {
        let distance = index as f64;
        let (u, v) = (u + step.a * distance, v + step.b * distance);
        *weight = PENDING;
        if !grid.footprint.lies_within(source, u, v) {
            continue;
        }
        let (across, down) = (grid.place(u), grid.place(v));
        let left = across.whole + grid.columns.first[across.phase];
        let top = down.whole + grid.rows.first[down.phase];
        let columns = grid.columns.cells;
        if left < 0
            || top < 0
            || left as usize + columns > source.width
            || top as usize + grid.rows.cells > source.height
        {
            continue;
        }
        let shares = grid.weights(across.phase, down.phase);
        let mut start = (top as usize * source.width + left as usize) * OPAQUE_CHANNELS;
        let mut sum = 0;
        for shares in shares.chunks_exact(columns) {
            let row = &source.bytes[start..start + columns * OPAQUE_CHANNELS + SOURCE_PADDING];
            for (bytes, share) in row.windows(4).step_by(OPAQUE_CHANNELS).zip(shares) {
                sum += spread(bytes) * u64::from(*share);
            }
            start += source.width * OPAQUE_CHANNELS;
        }
        *weight = 1.0;
        output[0] = field(sum);
        output[1] = field(sum >> SECOND_FIELD);
        output[2] = field(sum >> THIRD_FIELD);
        output[3] = 1.0;
    }
}

#[inline(always)]
fn spread(bytes: &[u8]) -> u64 {
    u64::from(bytes[0]) | u64::from(bytes[1]) << SECOND_FIELD | u64::from(bytes[2]) << THIRD_FIELD
}

#[inline(always)]
fn field(sum: u64) -> f32 {
    (sum & FIELD) as f32 / f32::from(WHOLE)
}
