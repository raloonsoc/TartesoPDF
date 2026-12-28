use crate::layout::{Port, Program, slice_at, slice_at_mut};

pub fn gather(program: &Program, count: usize, lanes: usize) {
    let stride = program.record_stride as usize;
    let records: &[f64] = slice_at(program.records, count * stride);
    for port in slice_at::<Port>(program.inputs, program.input_count as usize) {
        let column: &mut [f64] = slice_at_mut(port.address, lanes);
        for (lane, value) in column.iter_mut().enumerate() {
            *value = records[lane.min(count - 1) * stride + port.offset as usize];
        }
    }
}

pub fn scatter(program: &Program, count: usize) {
    let stride = program.record_stride as usize;
    let records: &mut [f64] = slice_at_mut(program.records, count * stride);
    for port in slice_at::<Port>(program.outputs, program.output_count as usize) {
        let step = port.step as usize;
        let column: &[f64] = slice_at(port.address, (count - 1) * step + 1);
        for lane in 0..count {
            records[lane * stride + port.offset as usize] = column[lane * step];
        }
    }
}
