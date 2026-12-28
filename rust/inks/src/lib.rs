#![no_std]

mod lattice;
mod layout;

use layout::Recent;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn convert_row(width: usize) {
    layout::check_recent();
    let mut previous = 0;
    let mut color = 0;
    for (inks, output) in layout::input(width).iter().zip(layout::output(width)) {
        let inks = u32::from_le_bytes(*inks);
        if color == 0 || inks != previous {
            previous = inks;
            color = converted(inks);
        }
        let [red, green, blue, _] = color.to_le_bytes();
        *output = [red, green, blue];
    }
}

fn converted(inks: u32) -> u32 {
    let recent = layout::recent(inks);
    let Recent { inks: known, color } = unsafe { *recent };
    if known == inks && color != 0 {
        return color;
    }
    let color = lattice::convert(inks);
    unsafe { *recent = Recent { inks, color } };
    color
}
