use crate::layout::{self, ProofLines};
use crate::outline::{ORIGIN, Pen, Point};

const MAX_CONTOURS: usize = 128;
const GROUP: usize = 8;
const MAX_GROUP_PAIRS: usize = 2048;
const CERTAINTY: f64 = 1e-12;
const BOX_MARGIN: f32 = 3e-7;
const NOWHERE: Reach = Reach([f32::INFINITY; 4]);

#[derive(Clone, Copy)]
pub struct Reach([f32; 4]);

#[derive(Clone, Copy)]
#[repr(C)]
pub struct Segment {
    from: Point,
    to: Point,
}

#[derive(Clone, Copy)]
struct Contour {
    start: usize,
    end: usize,
    area: f64,
    reach: Reach,
}

const EMPTY: Contour = Contour {
    start: 0,
    end: 0,
    area: 0.0,
    reach: NOWHERE,
};

pub struct Contours {
    lines: ProofLines,
    at: Point,
    count: usize,
    contours: [Contour; MAX_CONTOURS],
    finished: usize,
    open: Contour,
}

impl Pen for Contours {
    fn start(&mut self, at: Point) {
        self.at = at;
    }

    fn line(&mut self, to: Point) -> Option<()> {
        let (from, to) = (self.at, to);
        if from == to {
            return Some(());
        }
        self.at = to;
        *self.lines.segments.get_mut(self.count)? = Segment { from, to };
        let reach = reach_of(from, to);
        self.lines.reaches[self.count] = reach;
        self.open.reach = self.open.reach.joined(&reach);
        self.open.area += from.x * to.y - to.x * from.y;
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
            at: ORIGIN,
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
                *whole = whole.joined(reach);
            }
        }
        let mut remaining = MAX_GROUP_PAIRS;
        for first in 0..groups {
            for second in first..groups {
                if !meet(&group_reaches[first], &group_reaches[second]) {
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
                if meet(&reaches[left], &reaches[right])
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
            || (corner.x - before.x) * (after.x - corner.x)
                + (corner.y - before.y) * (after.y - corner.y)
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
                if other != index && meet(&around.reach, &reach) {
                    winding += self.turns(around, point);
                }
            }
            let inside = winding + if contour.area > 0.0 { 1 } else { -1 };
            lowest = lowest.min(winding).min(inside);
            highest = highest.max(winding).max(inside);
        }
        highest - lowest <= 1
    }

    fn turns(&self, contour: &Contour, point: Point) -> i32 {
        let mut winding = 0;
        for segment in &self.lines.segments[contour.start..contour.end] {
            let below = segment.from.y <= point.y;
            if below == (segment.to.y <= point.y) {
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

impl Reach {
    #[inline(always)]
    fn joined(&self, other: &Self) -> Self {
        let (Self(own), Self(theirs)) = (self, other);
        let least = |side: usize| {
            if own[side] < theirs[side] {
                own[side]
            } else {
                theirs[side]
            }
        };
        Self([least(0), least(1), least(2), least(3)])
    }
}

#[inline(always)]
fn reach_of(from: Point, to: Point) -> Reach {
    let (left, right) = if from.x < to.x {
        (from.x, to.x)
    } else {
        (to.x, from.x)
    };
    let (top, bottom) = if from.y < to.y {
        (from.y, to.y)
    } else {
        (to.y, from.y)
    };
    let widened = |side: f64| {
        let side = side as f32;
        side - side.abs() * BOX_MARGIN
    };
    Reach([
        widened(left),
        widened(top),
        widened(-right),
        widened(-bottom),
    ])
}

#[inline(always)]
fn meet(Reach(first): &Reach, Reach(second): &Reach) -> bool {
    first[0] <= -second[2]
        && first[2] <= -second[0]
        && first[1] <= -second[3]
        && first[3] <= -second[1]
}

fn apart(first: &Segment, second: &Segment) -> bool {
    on_one_side(first, second) || on_one_side(second, first)
}

fn on_one_side(line: &Segment, other: &Segment) -> bool {
    side(line.from, line.to, other.from) * side(line.from, line.to, other.to) > 0
}

fn cross(from: Point, to: Point, point: Point) -> f64 {
    (to.x - from.x) * (point.y - from.y) - (to.y - from.y) * (point.x - from.x)
}

fn side(from: Point, to: Point, point: Point) -> i32 {
    let along = (to.x - from.x) * (point.y - from.y);
    let across = (to.y - from.y) * (point.x - from.x);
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
