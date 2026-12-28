#![no_std]

mod lattice;
mod layout;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn convert_row(width: usize) {
    let mut previous = None;
    let mut color = [0; layout::CHANNELS];
    for (inks, output) in layout::input(width).iter().zip(layout::output(width)) {
        if previous != Some(*inks) {
            previous = Some(*inks);
            color = lattice::convert(*inks);
        }
        *output = color;
    }
}
