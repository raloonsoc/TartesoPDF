use crate::outline::{ORIGIN, Point};

const MAX_CORNERS: usize = 4;
const MIN_PIECES: usize = 3;

#[derive(Clone, Copy)]
pub struct Piece {
    corners: [Point; MAX_CORNERS],
    count: usize,
}

impl Piece {
    pub fn new(points: &[Point]) -> Self {
        let mut corners = [ORIGIN; MAX_CORNERS];
        corners[..points.len()].copy_from_slice(points);
        Self {
            corners,
            count: points.len(),
        }
    }

    #[inline(always)]
    pub fn points(&self) -> &[Point] {
        &self.corners[..self.count.min(MAX_CORNERS)]
    }
}

pub fn is_flat(pieces: &[Piece]) -> bool {
    let Some(start) = pieces.first().map(|piece| piece.points()[0]) else {
        return true;
    };
    let mut corners = pieces
        .iter()
        .flat_map(|piece| piece.points())
        .map(|corner| *corner - start);
    let along = corners.find(|toward| *toward != ORIGIN).unwrap_or(ORIGIN);
    corners.all(|toward| along.x * toward.y == along.y * toward.x)
}

pub fn is_simple(pieces: &[Piece]) -> bool {
    let count = pieces.len();
    if count < MIN_PIECES || !pieces.iter().all(advances) {
        return false;
    }
    pieces.iter().enumerate().all(|(first, piece)| {
        pieces
            .iter()
            .enumerate()
            .skip(first + 1)
            .all(|(second, other)| {
                if second == first + 1 {
                    meet_only_at_joint(piece, other)
                } else if first == 0 && second == count - 1 {
                    meet_only_at_joint(other, piece)
                } else {
                    apart(piece, other)
                }
            })
    })
}

fn advances(piece: &Piece) -> bool {
    let corners = piece.points();
    corners
        .windows(2)
        .any(|leg| turns_less_than_half(corners, leg[1] - leg[0]))
}

fn turns_less_than_half(corners: &[Point], along: Point) -> bool {
    along != ORIGIN
        && corners.windows(2).all(|leg| {
            let next = leg[1] - leg[0];
            let turn = cross(along, next);
            turn > 0.0 || (turn == 0.0 && dot(along, next) >= 0.0)
        })
}

fn meet_only_at_joint(before: &Piece, after: &Piece) -> bool {
    let joint = after.points()[0];
    [before, after]
        .into_iter()
        .flat_map(|piece| piece.points())
        .map(|corner| *corner - joint)
        .filter(|along| *along != ORIGIN)
        .any(|along| {
            let left = Point {
                x: -along.y,
                y: along.x,
            };
            let right = Point {
                x: along.y,
                y: -along.x,
            };
            splits(before, after, joint, left) || splits(before, after, joint, right)
        })
}

fn splits(before: &Piece, after: &Piece, joint: Point, normal: Point) -> bool {
    for corner in before.points() {
        let first = *corner - joint;
        let side = dot(first, normal);
        if side < 0.0 {
            return false;
        }
        if side != 0.0 {
            continue;
        }
        let doubles_back = after.points().iter().any(|next| {
            let second = *next - joint;
            first.x * second.y == first.y * second.x && dot(first, second) > 0.0
        });
        if doubles_back {
            return false;
        }
    }
    after
        .points()
        .iter()
        .all(|corner| dot(*corner - joint, normal) <= 0.0)
}

pub fn apart(first: &Piece, second: &Piece) -> bool {
    separated_along(first, second, Point { x: 1.0, y: 0.0 })
        || separated_along(first, second, Point { x: 0.0, y: 1.0 })
        || separated_by_hull(first, first, second)
        || separated_by_hull(second, first, second)
}

fn separated_by_hull(hull: &Piece, first: &Piece, second: &Piece) -> bool {
    let corners = hull.points();
    corners.iter().enumerate().any(|(index, from)| {
        corners[index + 1..].iter().any(|to| {
            let along = *to - *from;
            let across = Point {
                x: -along.y,
                y: along.x,
            };
            separated_along(first, second, across) || separated_along(first, second, along)
        })
    })
}

#[inline(always)]
fn separated_along(first: &Piece, second: &Piece, axis: Point) -> bool {
    let (first_min, first_max) = reach(first, axis);
    let (second_min, second_max) = reach(second, axis);
    second_max < first_min || second_min > first_max
}

#[inline(always)]
fn reach(piece: &Piece, axis: Point) -> (f64, f64) {
    let start = dot(piece.corners[0], axis);
    let mut reach = (start, start);
    for corner in &piece.points()[1..] {
        let value = dot(*corner, axis);
        if value < reach.0 {
            reach.0 = value;
        }
        if value > reach.1 {
            reach.1 = value;
        }
    }
    reach
}

#[inline(always)]
fn dot(first: Point, second: Point) -> f64 {
    first.x * second.x + first.y * second.y
}

#[inline(always)]
fn cross(first: Point, second: Point) -> f64 {
    first.x * second.y - first.y * second.x
}
