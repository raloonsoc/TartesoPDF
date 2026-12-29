use crate::float::whole_above;
use core::arch::wasm32::*;

const LANES: usize = 4;
const NOTHING: v128 = f32x4(0.0, 0.0, 0.0, 0.0);

#[inline(always)]
pub fn add_line(cells: &mut [f32], stride: usize, from: (f32, f32), to: (f32, f32)) {
    if from.1 == to.1 {
        return;
    }
    let (upper, lower, direction) = if from.1 < to.1 {
        (from, to, 1.0)
    } else {
        (to, from, -1.0)
    };
    let first = upper.1 as usize;
    let below = (first + 1) as f32;
    let mut start = first * stride;
    if lower.1 <= below {
        let height = (lower.1 - upper.1) * direction;
        add_row(&mut cells[start..], upper.0, lower.0, height);
        return;
    }
    let slope = (lower.0 - upper.0) / (lower.1 - upper.1);
    let limit = (stride - 2) as f32;
    let height = below - upper.1;
    let mut x = (upper.0 + slope * height).clamp(0.0, limit);
    add_row(&mut cells[start..], upper.0, x, height * direction);
    start += stride;
    let last = whole_above(f64::from(lower.1)) as usize - 1;
    for _ in first + 1..last {
        let next = (x + slope).clamp(0.0, limit);
        add_row(&mut cells[start..], x, next, direction);
        x = next;
        start += stride;
    }
    let height = (lower.1 - last as f32) * direction;
    add_row(&mut cells[start..], x, lower.0, height);
}

#[inline(always)]
fn add_row(line: &mut [f32], from: f32, to: f32, height: f32) {
    let (left, right) = if from < to { (from, to) } else { (to, from) };
    let first = left as usize;
    if right <= (first + 1) as f32 {
        let far = height * (0.5 * (left + right) - first as f32);
        line[first] += height - far;
        line[first + 1] += far;
        return;
    }
    let end = whole_above(f64::from(right)) as usize;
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

#[inline(never)]
pub fn clear(cells: &mut [f32]) {
    let (blocks, rest) = cells.as_chunks_mut::<LANES>();
    for block in blocks {
        store(block, NOTHING);
    }
    for cell in rest {
        *cell = 0.0;
    }
}

#[inline(never)]
pub fn integrate(cells: &mut [f32], stride: usize) {
    for line in cells.chunks_exact_mut(stride) {
        let mut winding = NOTHING;
        let (blocks, rest) = line.as_chunks_mut::<LANES>();
        for block in blocks {
            let cell = load(block);
            if v128_any_true(cell) {
                let pairs = f32x4_add(cell, i32x4_shuffle::<0, 4, 5, 6>(NOTHING, cell));
                let sums = f32x4_add(pairs, i32x4_shuffle::<0, 1, 4, 5>(NOTHING, pairs));
                let windings = f32x4_add(sums, winding);
                winding = i32x4_shuffle::<3, 3, 3, 3>(windings, windings);
                store(block, coverage(windings));
            } else {
                store(block, coverage(winding));
            }
        }
        for cell in rest {
            winding = f32x4_add(winding, f32x4_splat(*cell));
            *cell = f32x4_extract_lane::<0>(coverage(winding));
        }
    }
}

fn coverage(winding: v128) -> v128 {
    f32x4_min(f32x4_abs(winding), f32x4_splat(1.0))
}

fn load(block: &[f32; LANES]) -> v128 {
    unsafe { v128_load(block.as_ptr().cast()) }
}

fn store(block: &mut [f32; LANES], values: v128) {
    unsafe { v128_store(block.as_mut_ptr().cast(), values) }
}
