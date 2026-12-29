use crate::float::{at_least, at_most};
use crate::rows::{Row, Rows};
use crate::sort::{Sortable, sort_nearly_ordered};
use crate::table::Table;

const MAX_MERGES: usize = 4;

#[derive(Clone, Copy)]
pub struct Ranges {
    pub low: Table<f64>,
    pub high: Table<f64>,
    pub edge: Table<u32>,
}

impl Sortable for Ranges {
    #[inline(always)]
    fn key(&self, index: usize) -> f64 {
        self.low.get(index)
    }

    #[inline(always)]
    fn swap(&self, first: usize, second: usize) {
        self.low.swap(first, second);
        self.high.swap(first, second);
        self.edge.swap(first, second);
    }
}

impl Ranges {
    #[inline(always)]
    fn group_end(&self, from: usize, count: usize) -> usize {
        let mut reach = self.high.get(from);
        let mut end = from + 1;
        while end < count && self.low.get(end) <= reach {
            reach = at_least(self.high.get(end), reach);
            end += 1;
        }
        end
    }
}

impl Rows {
    #[inline(never)]
    pub fn order_edges(&self, top: f64, count: usize) {
        let ranges = &self.tables.ranges;
        let edges = &self.bands.edges;
        for index in 0..count {
            let edge = ranges.edge.get(index) as usize;
            let above = edges.x_at(edge, top);
            let below = edges.x_at(edge, top + 1.0);
            ranges.low.set(index, at_most(above, below));
            ranges.high.set(index, at_least(above, below));
        }
        sort_nearly_ordered(ranges, count);
        if count != self.alive {
            return;
        }
        for index in 0..count {
            self.tables.alive.set(index, ranges.edge.get(index));
        }
    }

    #[inline(never)]
    pub fn paint_groups(&self, top: f64, count: usize) {
        let ranges = &self.tables.ranges;
        let mut row = Row::new(top);
        while row.first < count {
            row.end = ranges.group_end(row.first, count);
            let mut change = self.prepare(&mut row);
            let mut merges = 0;
            while change.is_none() && row.end < count {
                merges += 1;
                row.end = if merges > MAX_MERGES {
                    count
                } else {
                    ranges.group_end(row.end, count)
                };
                change = self.prepare(&mut row);
            }
            self.paint_group(&mut row);
            row.outside = self.bands.wound(row.outside, change.unwrap_or(0));
            row.first = row.end;
        }
    }

    #[inline(always)]
    fn prepare(&self, row: &mut Row) -> Option<i32> {
        self.list_events(row);
        let mut total = 0;
        for index in 0..row.active {
            total += self.turn(self.bands.active.get(index));
        }
        let events = &self.tables.events;
        let mut change = 0;
        for index in 0..row.events {
            if index > 0 && events.y.get(index) != events.y.get(index - 1) && change != 0 {
                return None;
            }
            let turn = self.turn(events.edge.get(index));
            change += if events.starts.get(index) == 1 {
                turn
            } else {
                -turn
            };
        }
        (change == 0).then_some(total)
    }

    #[inline(always)]
    fn turn(&self, edge: u32) -> i32 {
        if self.bands.even_odd {
            1
        } else {
            i32::from(self.bands.edges.direction.get(edge as usize))
        }
    }
}
