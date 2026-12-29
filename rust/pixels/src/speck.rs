use crate::apart::{Piece, apart, is_flat, is_simple};
use crate::blend::Target;
use crate::float::whole_below;
use crate::outline::{CLOSE, CUBIC, LINE, MOVE, Matrix, ORIGIN, Point, QUADRATIC};
use crate::window::Window;

pub const MAX_PIECES: usize = 256;
pub const PIECE_SLOTS: usize = MAX_PIECES + 4;

const MAX_EXTENT: f64 = 1.0;
const MAX_SPLIT_EXTENT: f64 = 0.25;
const FULL_SHARE: f64 = 0.99;

#[derive(Clone, Copy)]
pub struct Corners {
    pub min: Point,
    pub max: Point,
}

impl Corners {
    fn around(point: Point) -> Self {
        Self {
            min: point,
            max: point,
        }
    }

    #[inline(always)]
    fn include(&mut self, point: Point) {
        self.min.x = self.min.x.min(point.x);
        self.min.y = self.min.y.min(point.y);
        self.max.x = self.max.x.max(point.x);
        self.max.y = self.max.y.max(point.y);
    }

    #[inline(always)]
    pub fn placed(&self, matrix: &Matrix) -> Self {
        let across = [matrix.a * self.min.x, matrix.a * self.max.x];
        let slant = [matrix.c * self.min.y, matrix.c * self.max.y];
        let skew = [matrix.b * self.min.x, matrix.b * self.max.x];
        let down = [matrix.d * self.min.y, matrix.d * self.max.y];
        Self {
            min: Point {
                x: matrix.e + across[0].min(across[1]) + slant[0].min(slant[1]),
                y: matrix.f + skew[0].min(skew[1]) + down[0].min(down[1]),
            },
            max: Point {
                x: matrix.e + across[0].max(across[1]) + slant[0].max(slant[1]),
                y: matrix.f + skew[0].max(skew[1]) + down[0].max(down[1]),
            },
        }
    }

    #[inline(always)]
    pub fn fits_a_pixel(&self) -> bool {
        self.max.x - self.min.x <= MAX_EXTENT && self.max.y - self.min.y <= MAX_EXTENT
    }

    #[inline(always)]
    fn splits_evenly(&self, ink: f64) -> bool {
        let width = self.max.x - self.min.x;
        let height = self.max.y - self.min.y;
        (width <= MAX_SPLIT_EXTENT && height <= MAX_SPLIT_EXTENT)
            || ink >= width * height * FULL_SHARE
    }

    fn overlaps(&self, other: &Self) -> bool {
        self.min.x < other.max.x
            && other.min.x < self.max.x
            && self.min.y < other.max.y
            && other.min.y < self.max.y
    }
}

#[derive(Clone, Copy)]
pub struct Contour {
    first: usize,
    end: usize,
    twice: f64,
    corners: Corners,
}

pub struct Scratch<'memory> {
    pub pieces: &'memory mut [Piece],
    pub contours: &'memory mut [Contour],
}

pub struct Speck {
    pub area: f64,
    pub corners: Corners,
}

pub enum Measure {
    Unsuitable,
    TooLarge,
    Measured(Speck),
}

#[inline(never)]
pub fn paint(speck: &Speck, matrix: &Matrix, target: &Target, color: u32, opacity: f64) -> bool {
    let placed = speck.corners.placed(matrix);
    if !placed.fits_a_pixel() {
        return false;
    }
    let ink = speck.area * (matrix.a * matrix.d - matrix.b * matrix.c).abs();
    let column = whole_below(placed.min.x);
    let row = whole_below(placed.min.y);
    let Some(window) = Window::around(target, column, row) else {
        return true;
    };
    let near_x = near_share(placed.min.x, placed.max.x, column);
    let near_y = near_share(placed.min.y, placed.max.y, row);
    if (near_x < 1.0 || near_y < 1.0) && !placed.splits_evenly(ink) {
        return false;
    }
    let cover = |right: i32, below: i32, coverage: f64| {
        window.cover(column + right, row + below, coverage, color, opacity);
    };
    cover(0, 0, ink * near_x * near_y);
    cover(1, 0, ink * (1.0 - near_x) * near_y);
    cover(0, 1, ink * near_x * (1.0 - near_y));
    cover(1, 1, ink * (1.0 - near_x) * (1.0 - near_y));
    true
}

#[inline(always)]
fn near_share(from: f64, to: f64, cell: i32) -> f64 {
    if to > from {
        ((f64::from(cell) + 1.0 - from) / (to - from)).min(1.0)
    } else {
        1.0
    }
}

#[inline(never)]
pub fn measure(verbs: &[u8], points: &[Point], scratch: Scratch, matrix: &Matrix) -> Measure {
    let Scratch { pieces, contours } = scratch;
    let Some(traced) = trace(verbs, points, pieces, contours) else {
        return Measure::Unsuitable;
    };
    let pieces = &*pieces;
    let mut count = 0;
    for index in 0..traced {
        let contour = contours[index];
        if !is_flat(&pieces[contour.first..contour.end]) {
            contours[count] = contour;
            count += 1;
        }
    }
    let inked = &contours[..count];
    let Some(first) = inked.first() else {
        return Measure::Measured(Speck {
            area: 0.0,
            corners: Corners::around(ORIGIN),
        });
    };
    let mut corners = first.corners;
    for contour in inked {
        corners.include(contour.corners.min);
        corners.include(contour.corners.max);
    }
    if !corners.placed(matrix).fits_a_pixel() {
        return Measure::TooLarge;
    }
    let simple = |contour: &Contour| is_simple(&pieces[contour.first..contour.end]);
    if !inked.iter().all(simple) {
        return Measure::Unsuitable;
    }
    match covered_area(inked, pieces) {
        Some(area) => Measure::Measured(Speck { area, corners }),
        None => Measure::Unsuitable,
    }
}

struct Tracer<'memory> {
    pieces: &'memory mut [Piece],
    contours: &'memory mut [Contour],
    piece_count: usize,
    contour_count: usize,
    open: bool,
    start: Point,
    at: Point,
}

impl Tracer<'_> {
    #[inline(always)]
    fn cross(&self, from: Point, to: Point) -> f64 {
        let first = from - self.start;
        let second = to - self.start;
        first.x * second.y - second.x * first.y
    }

    fn add(&mut self, corners: &[Point]) -> Option<()> {
        let contour = self.contours.get_mut(self.contour_count.checked_sub(1)?)?;
        for corner in corners {
            contour.corners.include(*corner);
        }
        if corners.iter().all(|corner| *corner == corners[0]) {
            return Some(());
        }
        *self.pieces.get_mut(self.piece_count)? = Piece::new(corners);
        self.piece_count += 1;
        contour.end = self.piece_count;
        Some(())
    }

    fn finish(&mut self) -> Option<()> {
        if self.open && self.at != self.start {
            self.add(&[self.at, self.start])?;
        }
        self.open = false;
        Some(())
    }

    fn open(&mut self) -> Option<()> {
        if self.open {
            return Some(());
        }
        *self.contours.get_mut(self.contour_count)? = Contour {
            first: self.piece_count,
            end: self.piece_count,
            twice: 0.0,
            corners: Corners::around(self.at),
        };
        self.contour_count += 1;
        self.open = true;
        Some(())
    }

    fn sweep(&mut self, twice: f64) {
        self.contours[self.contour_count - 1].twice += twice;
    }

    fn line(&mut self, end: Point) -> Option<()> {
        self.sweep(self.cross(self.at, end));
        self.add(&[self.at, end])
    }

    fn quadratic(&mut self, control: Point, end: Point) -> Option<()> {
        let start = self.at;
        self.sweep(
            (2.0 * self.cross(start, control)
                + self.cross(start, end)
                + 2.0 * self.cross(control, end))
                / 3.0,
        );
        let before = middle(start, control);
        let after = middle(control, end);
        let split = middle(before, after);
        self.add(&[start, before, split])?;
        self.add(&[split, after, end])
    }

    fn cubic(&mut self, first: Point, second: Point, end: Point) -> Option<()> {
        let start = self.at;
        self.sweep(
            (6.0 * self.cross(start, first)
                + 3.0 * self.cross(start, second)
                + self.cross(start, end)
                + 3.0 * self.cross(first, second)
                + 3.0 * self.cross(first, end)
                + 6.0 * self.cross(second, end))
                / 10.0,
        );
        let before = middle(start, first);
        let between = middle(first, second);
        let after = middle(second, end);
        let entering = middle(before, between);
        let leaving = middle(between, after);
        let split = middle(entering, leaving);
        self.add(&[start, before, entering, split])?;
        self.add(&[split, leaving, after, end])
    }
}

fn trace(
    verbs: &[u8],
    points: &[Point],
    pieces: &mut [Piece],
    contours: &mut [Contour],
) -> Option<usize> {
    let mut tracer = Tracer {
        pieces,
        contours,
        piece_count: 0,
        contour_count: 0,
        open: false,
        start: ORIGIN,
        at: ORIGIN,
    };
    let mut points = points.iter().copied();
    let mut next = || {
        points
            .next()
            .filter(|point| point.x.is_finite() && point.y.is_finite())
    };
    for verb in verbs {
        match *verb {
            MOVE => {
                tracer.finish()?;
                tracer.start = next()?;
                tracer.at = tracer.start;
                continue;
            }
            CLOSE => {
                tracer.finish()?;
                tracer.at = tracer.start;
                continue;
            }
            _ => tracer.open()?,
        }
        tracer.at = match *verb {
            LINE => {
                let end = next()?;
                tracer.line(end)?;
                end
            }
            QUADRATIC => {
                let (control, end) = (next()?, next()?);
                tracer.quadratic(control, end)?;
                end
            }
            CUBIC => {
                let (first, second, end) = (next()?, next()?, next()?);
                tracer.cubic(first, second, end)?;
                end
            }
            _ => return None,
        };
        if tracer.piece_count > MAX_PIECES {
            return None;
        }
    }
    tracer.finish()?;
    let count = tracer.contour_count;
    contours[..count]
        .iter()
        .all(|contour| contour.twice.is_finite())
        .then_some(count)
}

#[inline(always)]
fn middle(first: Point, second: Point) -> Point {
    (first + second) * 0.5
}

fn covered_area(contours: &[Contour], pieces: &[Piece]) -> Option<f64> {
    let mut area = 0.0;
    for (index, contour) in contours.iter().enumerate() {
        let own = &pieces[contour.first..contour.end];
        let mut around = 0;
        for (position, other) in contours.iter().enumerate() {
            if position == index || !contour.corners.overlaps(&other.corners) {
                continue;
            }
            let others = &pieces[other.first..other.end];
            if !own
                .iter()
                .all(|piece| others.iter().all(|next| apart(piece, next)))
            {
                return None;
            }
            around += winding_at(others, own[0].points()[0]);
        }
        let turn = i32::from(contour.twice > 0.0) - i32::from(contour.twice < 0.0);
        let inked = i32::from(around + turn != 0) - i32::from(around != 0);
        area += contour.twice.abs() / 2.0 * f64::from(inked);
    }
    Some(area)
}

fn winding_at(pieces: &[Piece], point: Point) -> i32 {
    let mut winding = 0;
    for piece in pieces {
        let corners = piece.points();
        let from = corners[0];
        let to = corners[corners.len() - 1];
        let turn = (to.x - from.x) * (point.y - from.y) - (to.y - from.y) * (point.x - from.x);
        if from.y <= point.y && to.y > point.y && turn > 0.0 {
            winding += 1;
        } else if from.y > point.y && to.y <= point.y && turn < 0.0 {
            winding -= 1;
        }
    }
    winding
}
