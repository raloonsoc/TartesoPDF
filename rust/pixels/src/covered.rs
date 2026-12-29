const STENCIL: usize = 1;
const TRANSLUCENT: usize = 4;
const MAX_CHANNEL: f32 = 255.0;

#[derive(Clone, Copy)]
#[repr(C)]
pub struct Piece {
    share: f32,
    image: u32,
    plane: u32,
}

pub struct Planes {
    pub colors: &'static [u8],
    pub coverage: &'static [u8],
    pub channels: usize,
}

pub struct Across {
    pub starts: &'static [u32],
    pub pieces: &'static [Piece],
    pub weights: &'static [f32],
}

pub struct Down {
    pub pieces: &'static [Piece],
    pub weight: f32,
}

#[derive(Default)]
struct Sum {
    red: f32,
    green: f32,
    blue: f32,
    alpha: f32,
}

#[inline(never)]
pub fn sample(
    outputs: &mut [[f32; 4]],
    weights: &mut [f32],
    planes: &Planes,
    across: &Across,
    down: &Down,
    ink: u32,
) {
    let [ink_red, ink_green, ink_blue, _] = ink.to_le_bytes().map(f32::from);
    let ranges = across.starts.iter().zip(&across.starts[1..]);
    let lines = outputs.iter_mut().zip(weights).zip(across.weights);
    for ((start, end), ((output, weight), covered)) in ranges.zip(lines) {
        let pieces = &across.pieces[*start as usize..*end as usize];
        let sum = match planes.channels {
            STENCIL => gather::<STENCIL>(planes, pieces, down.pieces),
            TRANSLUCENT => gather::<TRANSLUCENT>(planes, pieces, down.pieces),
            _ => gather::<3>(planes, pieces, down.pieces),
        };
        *weight = 0.0;
        if sum.alpha <= 0.0 {
            continue;
        }
        *weight = covered * down.weight;
        output[3] = sum.alpha / MAX_CHANNEL;
        if planes.channels == STENCIL {
            output[0] = ink_red;
            output[1] = ink_green;
            output[2] = ink_blue;
        } else {
            output[0] = sum.red / sum.alpha;
            output[1] = sum.green / sum.alpha;
            output[2] = sum.blue / sum.alpha;
        }
    }
}

#[inline(always)]
fn gather<const CHANNELS: usize>(planes: &Planes, across: &[Piece], down: &[Piece]) -> Sum {
    let mut sum = Sum::default();
    for row in down {
        for piece in across {
            let covered = planes.coverage[row.plane as usize + piece.plane as usize];
            let weight = f32::from(covered) * (row.share * piece.share);
            let start = row.image as usize + piece.image as usize;
            let color = &planes.colors[start..start + CHANNELS];
            let opacity = match CHANNELS {
                STENCIL => f32::from(color[0]) / MAX_CHANNEL,
                TRANSLUCENT => f32::from(color[3]) / MAX_CHANNEL,
                _ => 1.0,
            };
            sum.alpha += opacity * weight;
            if CHANNELS != STENCIL {
                sum.red += f32::from(color[0]) * weight;
                sum.green += f32::from(color[1]) * weight;
                sum.blue += f32::from(color[2]) * weight;
            }
        }
    }
    sum
}
