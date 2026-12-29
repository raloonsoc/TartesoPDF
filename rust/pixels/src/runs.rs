use crate::blend::{self, FULL_COVERAGE, Ink, OPAQUE, Target};
use crate::layout::{self, MIN_COVERAGE};

const ROW_MARK: u32 = 1 << 31;
const CONSTANT: u32 = 1;

#[inline(never)]
pub fn paint(target: &Target, words: &mut [f32], color: u32, opacity: f32) {
    let ink = Ink::new(color, opacity);
    let surface = layout::surface(target.width * target.height);
    let mut row = 0;
    let mut position = 0;
    while position < words.len() {
        let head = words[position].to_bits();
        position += 1;
        if head & ROW_MARK != 0 {
            row = (head & !ROW_MARK) as i32;
            continue;
        }
        let shape = words[position].to_bits();
        position += 1;
        let length = (shape >> 1) as usize;
        let constant = shape & CONSTANT != 0;
        let payload = if constant { 1 } else { length };
        let coverages = &mut words[position..position + payload];
        position += payload;
        let first = head as i32;
        let from = first.max(target.left);
        let to = (first + length as i32).min(target.right);
        if from >= to || row < target.top || row >= target.bottom {
            continue;
        }
        let count = (to - from) as usize;
        let start = row as usize * target.width + from as usize;
        let pixels = &mut surface[start..start + count];
        if target.masked {
            blend::mask(from, row, to, row + 1);
        }
        if !constant {
            let skipped = (from - first) as usize;
            let coverages = &mut coverages[skipped..skipped + count];
            if target.masked {
                for (coverage, weight) in coverages.iter_mut().zip(layout::mask(count)) {
                    *coverage *= weight;
                }
            }
            blend::tint(pixels, coverages, &ink);
        } else if target.masked {
            let thinned = Ink::new(color, opacity * coverages[0]);
            blend::tint(pixels, layout::mask(count), &thinned);
        } else {
            wash(pixels, coverages[0], color, opacity, &ink);
        }
    }
}

fn wash(pixels: &mut [u32], coverage: f32, color: u32, opacity: f32, ink: &Ink) {
    if coverage * opacity >= FULL_COVERAGE {
        pixels.fill(color | OPAQUE);
    } else if coverage > MIN_COVERAGE {
        blend::wash(pixels, coverage, ink);
    }
}
