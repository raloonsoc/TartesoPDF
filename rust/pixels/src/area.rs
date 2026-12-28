use crate::float::Rounding;

const WINDING_TOLERANCE: f32 = 1e-3;

pub fn add_line(cells: &mut [f32], stride: usize, rows: usize, from: (f64, f64), to: (f64, f64)) {
    let (upper, lower, direction) = if from.1 < to.1 {
        (from, to, 1.0)
    } else {
        (to, from, -1.0)
    };
    let (top, bottom) = (upper.1 as f32, lower.1 as f32);
    if top == bottom {
        return;
    }
    let slope = ((lower.0 - upper.0) / (lower.1 - upper.1)) as f32;
    let limit = (stride - 2) as f32;
    let mut x = upper.0 as f32;
    let first = top as usize;
    let last = rows.min(bottom.round_up() as usize);
    for (row, line) in cells
        .chunks_exact_mut(stride)
        .enumerate()
        .take(last)
        .skip(first)
    {
        let height = bottom.min((row + 1) as f32) - top.max(row as f32);
        let next = (x + slope * height).clamp(0.0, limit);
        add_row(line, x, next, height * direction);
        x = next;
    }
}

fn add_row(line: &mut [f32], from: f32, to: f32, height: f32) {
    let (left, right) = if from < to { (from, to) } else { (to, from) };
    let first = left as usize;
    let end = right.round_up() as usize;
    if end <= first + 1 {
        let middle = 0.5 * (left + right) - first as f32;
        line[first] += height * (1.0 - middle);
        line[first + 1] += height * middle;
        return;
    }
    let share = 1.0 / (right - left);
    let entry = 1.0 - (left - first as f32);
    let exit = right - (end - 1) as f32;
    let first_area = 0.5 * share * entry * entry;
    let last_area = 0.5 * share * exit * exit;
    line[first] += height * first_area;
    if end == first + 2 {
        line[first + 1] += height * (1.0 - first_area - last_area);
    } else {
        let second_area = share * (entry + 0.5);
        line[first + 1] += height * (second_area - first_area);
        for cell in &mut line[first + 2..end - 1] {
            *cell += height * share;
        }
        let before_last = second_area + (end - first - 3) as f32 * share;
        line[end - 1] += height * (1.0 - before_last - last_area);
    }
    line[end] += height * last_area;
}

pub fn integrate(cells: &mut [f32], stride: usize) -> bool {
    let mut low = 0.0f32;
    let mut high = 0.0f32;
    for line in cells.chunks_exact_mut(stride) {
        let mut winding = 0.0;
        for cell in line {
            winding += *cell;
            low = low.min(winding);
            high = high.max(winding);
            *cell = winding.abs();
        }
    }
    let overlapped = high > 1.0 + WINDING_TOLERANCE || low < -1.0 - WINDING_TOLERANCE;
    let mixed = high > WINDING_TOLERANCE && low < -WINDING_TOLERANCE;
    !overlapped && !mixed
}
