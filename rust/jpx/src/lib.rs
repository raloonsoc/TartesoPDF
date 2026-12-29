#![no_std]

mod arithmetic;
mod block;
mod color;
mod contexts;
mod layout;
mod raw;
mod wavelet;

use block::Placement;
use wavelet::Lift;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn begin_block(
    width: usize,
    height: usize,
    orientation: usize,
    style: u32,
    planes: u32,
    passes: u32,
) {
    layout::block().begin(width, height, orientation, style, planes, passes);
}

#[unsafe(no_mangle)]
pub extern "C" fn decode_segment(length: usize, passes: u32) -> i32 {
    i32::from(layout::block().decode(layout::input(length), passes))
}

#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn place_block(
    address: usize,
    length: usize,
    start: usize,
    step: usize,
    row_step: usize,
    shift: u32,
    delta: f64,
    reversible: i32,
) {
    let placement = Placement {
        start,
        step,
        row_step,
        shift,
    };
    let block = layout::block();
    if reversible != 0 {
        block.place(layout::integers(address, length), &placement, |magnitude| {
            (magnitude >> 1) as i32
        });
    } else {
        block.place(layout::floats(address, length), &placement, |magnitude| {
            (f64::from(magnitude) * delta) as f32
        });
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn spread_row(from: usize, to: usize, width: usize) {
    if width == 0 {
        return;
    }
    let source = layout::integers(from, width);
    let target = layout::integers(to, 2 * width - 1);
    for (output, &value) in target.iter_mut().step_by(2).zip(source.iter()) {
        *output = value;
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn synthesize_row(address: usize, width: usize, parity: usize, reversible: i32) {
    if reversible != 0 {
        wavelet::integer_row(layout::integers(address, width), parity);
    } else {
        wavelet::float_row(layout::floats(address, width), parity);
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn scale_row(address: usize, width: usize, high: i32) {
    wavelet::scale(layout::floats(address, width), high != 0);
}

#[unsafe(no_mangle)]
pub extern "C" fn lift_row(target: usize, above: usize, below: usize, width: usize, lift: u32) {
    let apart = |other: usize| other.abs_diff(target) >= width * 4;
    assert!(apart(above) && apart(below));
    match Lift::new(lift) {
        Lift::Scaled(factor) => wavelet::lift_floats(
            layout::floats(target, width),
            layout::read_floats(above, width),
            layout::read_floats(below, width),
            factor,
        ),
        Lift::Update => wavelet::update(
            layout::integers(target, width),
            layout::read_integers(above, width),
            layout::read_integers(below, width),
        ),
        Lift::Predict => wavelet::predict(
            layout::integers(target, width),
            layout::read_integers(above, width),
            layout::read_integers(below, width),
        ),
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn transform_colors(
    first: usize,
    second: usize,
    third: usize,
    length: usize,
    reversible: i32,
) {
    let apart = |one: usize, other: usize| one.abs_diff(other) >= length * 4;
    assert!(apart(first, second) && apart(second, third) && apart(first, third));
    if reversible != 0 {
        color::integers(
            layout::integers(first, length),
            layout::integers(second, length),
            layout::integers(third, length),
        );
    } else {
        color::floats(
            layout::floats(first, length),
            layout::floats(second, length),
            layout::floats(third, length),
        );
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn store_samples(address: usize, length: usize, depth: u32, reversible: i32) {
    let output = layout::output();
    if reversible != 0 {
        color::store_integers(layout::integers(address, length), output, depth);
    } else {
        color::store_floats(layout::floats(address, length), output, depth);
    }
}
