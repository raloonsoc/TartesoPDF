#![no_std]

mod chain;
mod circular;
mod integer;
mod layout;
mod machine;
mod memo;
mod natural;
mod operation;
mod records;

#[panic_handler]
fn stop(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

#[unsafe(no_mangle)]
pub extern "C" fn run(count: usize) {
    let program = layout::program();
    let lanes = count.next_multiple_of(machine::LANES_PER_ROUND);
    records::gather(program, count, lanes);
    machine::execute(program, lanes);
    records::scatter(program, count);
}

#[unsafe(no_mangle)]
pub extern "C" fn reset() {
    memo::reset();
}
