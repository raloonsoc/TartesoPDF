pub const SIGNIFICANT_WEST: u16 = 1;
pub const SIGNIFICANT_EAST: u16 = 1 << 1;
pub const SIGNIFICANT_NORTH: u16 = 1 << 2;
pub const SIGNIFICANT_SOUTH: u16 = 1 << 3;
pub const SIGNIFICANT_NORTHWEST: u16 = 1 << 4;
pub const SIGNIFICANT_NORTHEAST: u16 = 1 << 5;
pub const SIGNIFICANT_SOUTHWEST: u16 = 1 << 6;
pub const SIGNIFICANT_SOUTHEAST: u16 = 1 << 7;
pub const NEIGHBORS: u16 = 0xff;
pub const NEGATIVE_WEST: u16 = 1 << 8;
pub const NEGATIVE_EAST: u16 = 1 << 9;
pub const NEGATIVE_NORTH: u16 = 1 << 10;
pub const NEGATIVE_SOUTH: u16 = 1 << 11;
pub const SIGNIFICANT: u16 = 1 << 12;
pub const VISITED: u16 = 1 << 13;
pub const REFINED: u16 = 1 << 14;
pub const NEGATIVE: u16 = 1 << 15;
pub const BELOW: u16 =
    SIGNIFICANT_SOUTH | SIGNIFICANT_SOUTHWEST | SIGNIFICANT_SOUTHEAST | NEGATIVE_SOUTH;

pub const REFINEMENT_ALONE: usize = 14;
pub const REFINEMENT_NEIGHBORS: usize = 15;
pub const REFINEMENT_AGAIN: usize = 16;
pub const RUN: usize = 17;
pub const UNIFORM: usize = 18;
pub const COUNT: usize = 19;

const SIGN_BASE: u8 = 9;
const SIGN_FLIP: u8 = 32;
const DIAGONAL_BAND: usize = 3;
const HORIZONTAL_BAND: usize = 1;

static ZERO_CODING: [[u8; 256]; 4] = zero_coding();
static SIGN_CODING: [u8; 256] = sign_coding();

pub fn zero_coding_of(orientation: usize) -> &'static [u8; 256] {
    &ZERO_CODING[orientation]
}

pub fn sign_context(state: u16) -> (usize, u32) {
    let key = (state & 0x0f) | ((state >> 4) & 0xf0);
    let entry = SIGN_CODING[usize::from(key)];
    (
        usize::from(entry & (SIGN_FLIP - 1)),
        u32::from(entry >= SIGN_FLIP),
    )
}

const fn zero_coding() -> [[u8; 256]; 4] {
    let mut table = [[0; 256]; 4];
    let mut orientation = 0;
    while orientation < 4 {
        let mut flags = 0;
        while flags < 256 {
            table[orientation][flags] = zero_context(orientation, flags as u16);
            flags += 1;
        }
        orientation += 1;
    }
    table
}

const fn zero_context(orientation: usize, flags: u16) -> u8 {
    let across = (flags & (SIGNIFICANT_WEST | SIGNIFICANT_EAST)).count_ones();
    let down = (flags & (SIGNIFICANT_NORTH | SIGNIFICANT_SOUTH)).count_ones();
    let corners = SIGNIFICANT_NORTHWEST
        | SIGNIFICANT_NORTHEAST
        | SIGNIFICANT_SOUTHWEST
        | SIGNIFICANT_SOUTHEAST;
    let diagonal = (flags & corners).count_ones();
    if orientation == DIAGONAL_BAND {
        return diagonal_context(diagonal, across + down);
    }
    let (horizontal, vertical) = if orientation == HORIZONTAL_BAND {
        (down, across)
    } else {
        (across, down)
    };
    match (horizontal, vertical, diagonal) {
        (2, _, _) => 8,
        (1, 1.., _) => 7,
        (1, 0, 1..) => 6,
        (1, 0, 0) => 5,
        (_, 2, _) => 4,
        (_, 1, _) => 3,
        (_, _, 0) => 0,
        (_, _, 1) => 1,
        _ => 2,
    }
}

const fn diagonal_context(diagonal: u32, straight: u32) -> u8 {
    let near = if straight > 2 { 2 } else { straight as u8 };
    match diagonal {
        0 => near,
        1 => 3 + near,
        2 if straight > 0 => 7,
        2 => 6,
        _ => 8,
    }
}

const fn sign_coding() -> [u8; 256] {
    let mut table = [0; 256];
    let mut key = 0;
    while key < 256 {
        let horizontal = clamp_sign(contribution(key, 0) + contribution(key, 1));
        let vertical = clamp_sign(contribution(key, 2) + contribution(key, 3));
        let flipped = horizontal < 0 || (horizontal == 0 && vertical < 0);
        let towards = if flipped { -vertical } else { vertical };
        let offset = if horizontal == 0 {
            vertical.unsigned_abs()
        } else {
            (3 + towards) as u8
        };
        table[key] = SIGN_BASE + offset + if flipped { SIGN_FLIP } else { 0 };
        key += 1;
    }
    table
}

const fn contribution(key: usize, side: usize) -> i8 {
    if (key >> side) & 1 == 0 {
        0
    } else if (key >> (side + 4)) & 1 == 0 {
        1
    } else {
        -1
    }
}

const fn clamp_sign(value: i8) -> i8 {
    if value > 1 {
        1
    } else if value < -1 {
        -1
    } else {
        value
    }
}
