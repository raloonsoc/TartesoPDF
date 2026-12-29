#![no_std]

mod average;
mod block;
mod codes;
mod color;
mod entropy;
mod layout;
mod scan;
mod transform;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn begin_scan() {
    scan::list_whole_codes(layout::scan());
}

#[unsafe(no_mangle)]
pub extern "C" fn decode_row() -> i32 {
    let mut state = layout::state();
    let decoded = scan::decode_row(layout::scan(), &mut state);
    layout::store_state(state);
    i32::from(decoded.is_some())
}

#[unsafe(no_mangle)]
pub extern "C" fn convert_row(
    luma: usize,
    blue: usize,
    red: usize,
    output: usize,
    width: usize,
    halved: i32,
) {
    let halvings = usize::from(halved != 0);
    let chroma = (width + halvings) >> halvings;
    color::convert(
        layout::bytes(luma, width),
        layout::bytes(blue, chroma),
        layout::bytes(red, chroma),
        layout::bytes_mut(output, width * 3),
        halvings,
    );
}

#[unsafe(no_mangle)]
pub extern "C" fn complement_row(colors: usize, black: usize, output: usize, width: usize) {
    color::complement_with_black(
        layout::bytes(colors, width * 3),
        layout::bytes(black, width),
        layout::bytes_mut(output, width * 4),
    );
}
