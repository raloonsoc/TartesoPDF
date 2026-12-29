const ALPHA: f32 = -1.586_134_3;
const BETA: f32 = -0.052_980_12;
const GAMMA: f32 = 0.882_911_1;
const DELTA: f32 = 0.443_506_85;
const LOW_SCALE: f32 = 1.230_174_1;
const HIGH_SCALE: f32 = 1.0 / LOW_SCALE;

pub enum Lift {
    Scaled(f32),
    Update,
    Predict,
}

impl Lift {
    pub fn new(code: u32) -> Self {
        match code {
            0 => Self::Scaled(DELTA),
            1 => Self::Scaled(GAMMA),
            2 => Self::Scaled(BETA),
            3 => Self::Scaled(ALPHA),
            4 => Self::Update,
            _ => Self::Predict,
        }
    }
}

pub fn scale(row: &mut [f32], high: bool) {
    let factor = if high { HIGH_SCALE } else { LOW_SCALE };
    for value in row {
        *value *= factor;
    }
}

pub fn lift_floats(target: &mut [f32], above: &[f32], below: &[f32], factor: f32) {
    for ((value, above), below) in target.iter_mut().zip(above).zip(below) {
        *value -= factor * (above + below);
    }
}

pub fn update(target: &mut [i32], above: &[i32], below: &[i32]) {
    for ((value, &above), &below) in target.iter_mut().zip(above).zip(below) {
        *value = updated(*value, above, below);
    }
}

pub fn predict(target: &mut [i32], above: &[i32], below: &[i32]) {
    for ((value, &above), &below) in target.iter_mut().zip(above).zip(below) {
        *value = predicted(*value, above, below);
    }
}

pub fn float_row(row: &mut [f32], parity: usize) {
    let factors = if parity == 0 {
        [LOW_SCALE, HIGH_SCALE]
    } else {
        [HIGH_SCALE, LOW_SCALE]
    };
    scale_alternate(row, factors);
    let steps = [DELTA, GAMMA, BETA, ALPHA];
    let lift =
        |step: usize, value: f32, before: f32, after: f32| value - steps[step] * (before + after);
    cascade::<f32, 4>(row, parity, lift);
}

pub fn integer_row(row: &mut [i32], parity: usize) {
    cascade::<i32, 2>(row, parity, |step, value, before, after| {
        if step == 0 {
            updated(value, before, after)
        } else {
            predicted(value, before, after)
        }
    });
}

#[inline(never)]
fn scale_alternate(row: &mut [f32], factors: [f32; 2]) {
    for pair in row.chunks_mut(2) {
        for (value, factor) in pair.iter_mut().zip(factors) {
            *value *= factor;
        }
    }
}

fn updated(value: i32, before: i32, after: i32) -> i32 {
    value.wrapping_sub(before.wrapping_add(after).wrapping_add(2) >> 2)
}

fn predicted(value: i32, before: i32, after: i32) -> i32 {
    value.wrapping_add(before.wrapping_add(after) >> 1)
}

fn cascade<T: Copy, const STEPS: usize>(
    row: &mut [T],
    first: usize,
    lift: impl Fn(usize, T, T, T) -> T + Copy,
) {
    let mut front = first;
    while front < STEPS {
        lift_mirrored::<T, STEPS>(row, front, lift);
        front += 2;
    }
    if front < row.len() {
        front += 2 * lift_inside::<T, STEPS>(&mut row[front - STEPS..], lift);
    }
    while front < row.len() + STEPS {
        lift_mirrored::<T, STEPS>(row, front, lift);
        front += 2;
    }
}

#[inline(never)]
fn lift_mirrored<T: Copy, const STEPS: usize>(
    row: &mut [T],
    front: usize,
    lift: impl Fn(usize, T, T, T) -> T,
) {
    let last = row.len() - 1;
    for step in 0..STEPS.min(front + 1) {
        let index = front - step;
        if index > last {
            continue;
        }
        let before = if index == 0 { 1 } else { index - 1 };
        let after = if index == last { last - 1 } else { index + 1 };
        row[index] = lift(step, row[index], row[before], row[after]);
    }
}

#[inline(never)]
fn lift_inside<T: Copy, const STEPS: usize>(
    row: &mut [T],
    lift: impl Fn(usize, T, T, T) -> T,
) -> usize {
    let ahead = STEPS / 2;
    let mut settled: [T; STEPS] = core::array::from_fn(|step| row[STEPS - 1 - step]);
    let (pairs, _) = row.as_chunks_mut::<2>();
    let count = pairs.len() - ahead;
    for index in 0..count {
        let [mut current, mut after] = pairs[index + ahead];
        for (step, settled) in settled.iter_mut().enumerate() {
            let before = *settled;
            let lifted = lift(step, current, before, after);
            *settled = after;
            after = lifted;
            current = before;
        }
        pairs[index] = [current, after];
    }
    for (step, value) in settled.into_iter().enumerate() {
        row[2 * count + STEPS - 1 - step] = value;
    }
    count
}
