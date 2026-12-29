use crate::blend::{Ink, OPAQUE, Target};
use crate::layout;

const SIDE: i32 = 2;
const WINDOW_CELLS: usize = (SIDE * SIDE) as usize;
const MAX_CHANNEL: f64 = 255.0;

pub struct Window<'target> {
    target: &'target Target,
    masked: bool,
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

impl<'target> Window<'target> {
    #[inline(always)]
    pub fn around(target: &'target Target, column: i32, row: i32) -> Option<Self> {
        let mut window = Self {
            target,
            masked: false,
            left: target.left.max(0).max(column),
            top: target.top.max(0).max(row),
            right: target
                .right
                .min(target.width as i32)
                .min(column.saturating_add(SIDE)),
            bottom: target
                .bottom
                .min(target.height as i32)
                .min(row.saturating_add(SIDE)),
        };
        if window.left >= window.right || window.top >= window.bottom {
            return None;
        }
        window.masked = target.weighs(window.left, window.top, window.right, window.bottom);
        Some(window)
    }

    #[inline(always)]
    pub fn cover(&self, column: i32, row: i32, coverage: f64, color: u32, opacity: f64) {
        let outside = column < self.left
            || column >= self.right
            || row < self.top
            || row >= self.bottom
            || !self.target.stripes.paints(row);
        if outside || coverage.is_nan() || coverage <= 0.0 {
            return;
        }
        let alpha = coverage.min(1.0) * self.weight(column, row) * opacity;
        if alpha <= 0.0 {
            return;
        }
        let surface = layout::surface(self.target.width * self.target.height);
        let pixel = &mut surface[row as usize * self.target.width + column as usize];
        *pixel = over(*pixel, color, alpha);
    }

    #[inline(always)]
    fn weight(&self, column: i32, row: i32) -> f64 {
        if !self.masked {
            return 1.0;
        }
        let stride = self.right - self.left;
        let index = (row - self.top) * stride + column - self.left;
        f64::from(layout::mask(WINDOW_CELLS)[index as usize])
    }
}

#[inline(always)]
fn over(backdrop: u32, color: u32, alpha: f64) -> u32 {
    if alpha >= 1.0 {
        return color | OPAQUE;
    }
    match backdrop >> 24 {
        0 => color | (((alpha * MAX_CHANNEL + 0.5) as u32) << 24),
        255 => {
            let mixed = |shift: u32| {
                let below = f64::from((backdrop >> shift) & 0xff);
                let above = f64::from((color >> shift) & 0xff);
                ((below + (above - below) * alpha + 0.5) as u32) << shift
            };
            mixed(0) | mixed(8) | mixed(16) | OPAQUE
        }
        _ => over_translucent(backdrop, color, alpha),
    }
}

#[inline(never)]
fn over_translucent(backdrop: u32, color: u32, alpha: f64) -> u32 {
    Ink::new(color, 1.0).over(backdrop, alpha as f32)
}
