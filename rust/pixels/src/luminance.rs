const MAX_CHANNEL: f64 = 255.0;
const RED: f64 = 0.3;
const GREEN: f64 = 0.59;
const BLUE: f64 = 0.11;
const CHANNEL_MASK: u32 = 0xff;

#[inline(never)]
pub fn measure_colors(pixels: &mut [u32]) {
    let mut latest = 0;
    let mut value = 0.0_f32.to_bits();
    for pixel in pixels {
        let color = *pixel;
        if color != latest {
            latest = color;
            value = (luminance(color) as f32).to_bits();
        }
        *pixel = value;
    }
}

#[inline(never)]
pub fn measure_alphas(pixels: &mut [u32]) {
    for pixel in pixels {
        let alpha = f64::from(*pixel >> 24) / MAX_CHANNEL;
        *pixel = (alpha as f32).to_bits();
    }
}

#[inline(always)]
fn luminance(color: u32) -> f64 {
    let channel = |shift: u32| f64::from(color >> shift & CHANNEL_MASK) / MAX_CHANNEL;
    (RED * channel(0) + GREEN * channel(8) + BLUE * channel(16)).min(1.0)
}
