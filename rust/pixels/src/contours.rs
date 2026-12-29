use crate::layout::{self, ProofLines};
use crate::outline::{Pen, Point};
use core::arch::wasm32::*;

type Place = (f64, f64);

const MAX_CONTOURS: usize = 128;
const GROUP: usize = 8;
const MAX_GROUP_PAIRS: usize = 2048;
const CERTAINTY: f64 = 1e-12;
const BOX_MARGIN: f32 = 3e-7;
const NOWHERE: v128 = f32x4(f32::INFINITY, f32::INFINITY, f32::INFINITY, f32::INFINITY);

#[derive(Clone, Copy)]
#[repr(C)]
pub struct Segment {
    from: Place,
    to: Place,
}

#[derive(Clone, Copy)]
struct Contour {
    start: usize,
    end: usize,
    area: f64,
    reach: v128,
}

const EMPTY: Contour = Contour {
    start: 0,
    end: 0,
    area: 0.0,
    reach: NOWHERE,
};

pub struct Contours {
    lines: ProofLines,
    at: Place,
    count: usize,
    contours: [Contour; MAX_CONTOURS],
    finished: usize,
    open: Contour,
}

impl Pen for Contours {
    fn start(&mut self, at: Point) {
        self.at = place_of(at);
    }

    fn line(&mut self, to: Point) -> Option<()> {
        let (from, to) = (self.at, place_of(to));
        if from == to {
            return Some(());
        }
        self.at = to;
        *self.lines.segments.get_mut(self.count)? = Segment { from, to };
        let reach = reach_of(from, to);
        self.lines.reaches[self.count] = reach;
        self.open.reach = f32x4_min(self.open.reach, reach);
        self.open.area += from.0 * to.1 - to.0 * from.1;
        self.count += 1;
        Some(())
    }

    fn close(&mut self) -> Option<()> {
        let start = self.open.start;
        if self.count > start {
            let contour = Contour {
                end: self.count,
                ..self.open
            };
            *self.contours.get_mut(self.finished)? = contour;
            self.finished += 1;
        }
        self.open = Contour {
            start: self.count,
            ..EMPTY
        };
        Some(())
    }
}

impl Contours {
    pub fn new() -> Self {
        Self {
            lines: layout::proof_lines(),
            at: (0.0, 0.0),
            count: 0,
            contours: [EMPTY; MAX_CONTOURS],
            finished: 0,
            open: EMPTY,
        }
    }

    pub fn are_simple(&self) -> bool {
        self.are_apart() && self.wind_once()
    }

    fn are_apart(&self) -> bool {
        let reaches = &self.lines.reaches[..self.count];
        let groups = self.count.div_ceil(GROUP);
        let mut group_reaches = [NOWHERE; layout::MAX_SEGMENTS / GROUP];
        for (whole, members) in group_reaches.iter_mut().zip(reaches.chunks(GROUP)) {
            for reach in members {
                *whole = f32x4_min(*whole, *reach);
            }
        }
        let mut remaining = MAX_GROUP_PAIRS;
        for first in 0..groups {
            for second in first..groups {
                if !meet(group_reaches[first], group_reaches[second]) {
                    continue;
                }
                if remaining == 0 || !self.groups_are_apart(first * GROUP, second * GROUP) {
                    return false;
                }
                remaining -= 1;
            }
        }
        true
    }

    fn groups_are_apart(&self, first: usize, second: usize) -> bool {
        let reaches = &self.lines.reaches[..self.count];
        for left in first..self.count.min(first + GROUP) {
            for right in second.max(left + 1)..self.count.min(second + GROUP) {
                if meet(reaches[left], reaches[right])
                    && !self.are_neighbours(left, right)
                    && !apart(&self.lines.segments[left], &self.lines.segments[right])
                {
                    return false;
                }
            }
        }
        true
    }

    fn are_neighbours(&self, left: usize, right: usize) -> bool {
        let (left, right) = (&self.lines.segments[left], &self.lines.segments[right]);
        let shared = if left.to == right.from {
            (left.from, left.to, right.to)
        } else if right.to == left.from {
            (right.from, right.to, left.to)
        } else {
            return false;
        };
        let (before, corner, after) = shared;
        side(before, corner, after) != 0
            || (corner.0 - before.0) * (after.0 - corner.0)
                + (corner.1 - before.1) * (after.1 - corner.1)
                > 0.0
    }

    fn wind_once(&self) -> bool {
        let contours = &self.contours[..self.finished];
        let (mut lowest, mut highest) = (0, 0);
        for (index, contour) in contours.iter().enumerate() {
            let point = self.lines.segments[contour.start].from;
            let reach = reach_of(point, point);
            let mut winding = 0;
            for (other, around) in contours.iter().enumerate() {
                if other != index && meet(around.reach, reach) {
                    winding += self.turns(around, point);
                }
            }
            let inside = winding + if contour.area > 0.0 { 1 } else { -1 };
            lowest = lowest.min(winding).min(inside);
            highest = highest.max(winding).max(inside);
        }
        highest - lowest <= 1
    }

    fn turns(&self, contour: &Contour, point: Place) -> i32 {
        let mut winding = 0;
        for segment in &self.lines.segments[contour.start..contour.end] {
            let below = segment.from.1 <= point.1;
            if below == (segment.to.1 <= point.1) {
                continue;
            }
            let turn = cross(segment.from, segment.to, point);
            if below && turn > 0.0 {
                winding += 1;
            } else if !below && turn < 0.0 {
                winding -= 1;
            }
        }
        winding
    }
}

fn place_of(point: Point) -> Place {
    (
        f64x2_extract_lane::<0>(point),
        f64x2_extract_lane::<1>(point),
    )
}

fn reach_of(from: Place, to: Place) -> v128 {
    let low = f64x2_min(f64x2(from.0, from.1), f64x2(to.0, to.1));
    let high = f64x2_max(f64x2(from.0, from.1), f64x2(to.0, to.1));
    let reach = i64x2_shuffle::<0, 2>(
        f32x4_demote_f64x2_zero(low),
        f32x4_demote_f64x2_zero(f64x2_neg(high)),
    );
    f32x4_sub(reach, f32x4_mul(f32x4_abs(reach), f32x4_splat(BOX_MARGIN)))
}

fn meet(first: v128, second: v128) -> bool {
    let opposite = f32x4_neg(i32x4_shuffle::<2, 3, 0, 1>(second, second));
    u32x4_all_true(f32x4_le(first, opposite))
}

fn apart(first: &Segment, second: &Segment) -> bool {
    on_one_side(first, second) || on_one_side(second, first)
}

fn on_one_side(line: &Segment, other: &Segment) -> bool {
    side(line.from, line.to, other.from) * side(line.from, line.to, other.to) > 0
}

fn cross(from: Place, to: Place, point: Place) -> f64 {
    (to.0 - from.0) * (point.1 - from.1) - (to.1 - from.1) * (point.0 - from.0)
}

fn side(from: Place, to: Place, point: Place) -> i32 {
    let along = (to.0 - from.0) * (point.1 - from.1);
    let across = (to.1 - from.1) * (point.0 - from.0);
    let margin = CERTAINTY * (along.abs() + across.abs());
    let turn = along - across;
    if turn > margin {
        1
    } else if turn < -margin {
        -1
    } else {
        0
    }
}
