use crate::average::Points;
use crate::block::Block;
use crate::codes::{self, WholeCodes};
use crate::entropy::Reader;
use crate::layout::{self, BLOCK_AREA, Component, Huffman, MAX_COMPONENTS, Scan, State};
use crate::transform::{self, SIDE};

const MAX_DC_CATEGORY: u32 = 16;
const ZERO_RUN: u32 = 0xf0;
const ZIGZAG: [u8; BLOCK_AREA] = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20,
    13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59,
    52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

struct Plane {
    component: Component,
    dc: &'static Huffman,
    ac: &'static Huffman,
    whole_codes: &'static WholeCodes,
    quantization: &'static [u16; BLOCK_AREA],
    points: Points,
    samples: &'static mut [u8],
    stride: usize,
}

impl Plane {
    fn new(component: Component) -> Self {
        let points = Points {
            across: (component.points_across as usize).min(SIDE),
            down: (component.points_down as usize).min(SIDE),
        };
        let stride = component.blocks_wide as usize * points.across;
        let rows = component.vertical as usize * points.down;
        Self {
            component,
            dc: layout::huffman(component.dc_table),
            ac: layout::huffman(component.ac_table),
            whole_codes: layout::whole_codes(component.ac_table),
            quantization: layout::quantization(component.quantization),
            points,
            samples: layout::bytes_mut(component.plane as usize, stride * rows),
            stride,
        }
    }
}

pub fn list_whole_codes(scan: &Scan) {
    for component in &scan.components[..scan.component_count as usize] {
        let table = layout::huffman(component.ac_table);
        layout::store_whole_codes(component.ac_table, codes::list_whole_codes(table));
    }
}

pub fn decode_row(scan: &Scan, state: &mut State) -> Option<()> {
    let count = scan.component_count as usize;
    let mut planes: [Option<Plane>; MAX_COMPONENTS] = [const { None }; MAX_COMPONENTS];
    for (plane, component) in planes.iter_mut().zip(&scan.components).take(count) {
        *plane = Some(Plane::new(*component));
    }
    let data = layout::bytes(scan.data as usize, scan.data_length as usize);
    let mut reader = Reader::new(data, state);
    let mut block = Block::new();
    for column in 0..scan.mcu_columns as usize {
        let interval = scan.restart_interval;
        if interval > 0 && state.mcu_index > 0 && state.mcu_index % interval == 0 {
            reader.restart()?;
            state.predictors = [0; MAX_COMPONENTS];
        }
        for (plane, predictor) in planes.iter_mut().flatten().zip(&mut state.predictors) {
            decode_unit(&mut reader, plane, predictor, column, &mut block)?;
        }
        state.mcu_index += 1;
    }
    reader.store(state);
    Some(())
}

#[inline(never)]
fn decode_unit(
    reader: &mut Reader,
    plane: &mut Plane,
    predictor: &mut i32,
    column: usize,
    block: &mut Block,
) -> Option<()> {
    let across = plane.component.horizontal as usize;
    for vertical in 0..plane.component.vertical as usize {
        for horizontal in 0..across {
            let last = decode_block(reader, plane, predictor, block)?;
            let x = column * across + horizontal;
            if x < plane.component.blocks_wide as usize {
                let start = vertical * plane.points.down * plane.stride + x * plane.points.across;
                let samples = &mut plane.samples[start..];
                if last == 0 {
                    let mean = *predictor * i32::from(plane.quantization[0]);
                    transform::flat(mean, plane.points, samples, plane.stride);
                } else {
                    transform::inverse(block, plane.points, samples, plane.stride);
                }
            }
            if last > 0 {
                block.clear();
            }
        }
    }
    Some(())
}

#[inline(never)]
fn decode_block(
    shared: &mut Reader,
    plane: &Plane,
    predictor: &mut i32,
    block: &mut Block,
) -> Option<usize> {
    let mut reader = shared.detached();
    let quantization = plane.quantization;
    let category = reader.symbol(plane.dc)?;
    if category > MAX_DC_CATEGORY {
        return None;
    }
    let value = i16::try_from(*predictor + reader.extended(category)?).ok()?;
    *predictor = i32::from(value);
    block.set(0, *predictor * i32::from(quantization[0]));
    let mut index = 1;
    let mut last = 0;
    while index < BLOCK_AREA {
        let coefficient = if let Some(code) = reader.whole_coefficient(plane.whole_codes) {
            if code.advance() == 0 {
                break;
            }
            index += code.advance() - 1;
            code.value()
        } else {
            let symbol = reader.symbol(plane.ac)?;
            let size = symbol & 15;
            if size == 0 {
                if symbol != ZERO_RUN {
                    break;
                }
                index += 16;
                continue;
            }
            index += (symbol >> 4) as usize;
            i32::from(reader.extended(size)? as i16)
        };
        let natural = usize::from(*ZIGZAG.get(index)?) & (BLOCK_AREA - 1);
        block.set(natural, coefficient * i32::from(quantization[natural]));
        last = index;
        index += 1;
    }
    shared.resume(&reader);
    Some(last)
}
