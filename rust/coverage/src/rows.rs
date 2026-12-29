use crate::band::{Band, Bands, MAX_CROSSINGS};
use crate::charge;
use crate::crowded::{CrowdedRow, MIN_CROWD};
use crate::edges::Bounds;
use crate::float::at_most;
use crate::groups::Ranges;
use crate::sampled::SampledRow;
use crate::sort::{Sortable, sort};
use crate::stripes::Stripes;
use crate::table::Table;

const ROW_EDGE_WORK: usize = 16;
const MAX_ROW_WORK: usize = 4096;
const MAX_EXACT_EDGES: usize = 64;
const MAX_CROSSING_WORK: usize = MAX_ROW_WORK * MAX_EXACT_EDGES;
const PAIR: usize = 2;
const NO_EDGE: u32 = u32::MAX;
const EMPTY_BYTE: u8 = 0xff;
pub const NO_ROW: i32 = -1;

const _: () = assert!(MAX_EXACT_EDGES * (MAX_EXACT_EDGES - 1) / 2 <= MAX_CROSSINGS);
const _: () = assert!((MAX_EXACT_EDGES + 1) * MAX_EXACT_EDGES / 2 > MAX_CROSSINGS);

#[derive(Clone, Copy)]
pub struct Events {
    pub y: Table<f64>,
    pub edge: Table<u32>,
    pub starts: Table<u32>,
}

impl Sortable for Events {
    #[inline(always)]
    fn key(&self, index: usize) -> f64 {
        self.y.get(index)
    }

    #[inline(always)]
    fn swap(&self, first: usize, second: usize) {
        self.y.swap(first, second);
        self.edge.swap(first, second);
        self.starts.swap(first, second);
    }
}

#[derive(Clone, Copy)]
pub struct RowTables {
    pub heads: Table<u32>,
    pub next: Table<u32>,
    pub end_row: Table<i32>,
    pub position: Table<u32>,
    pub alive: Table<u32>,
    pub ranges: Ranges,
    pub events: Events,
}

pub struct Rows {
    pub tables: RowTables,
    pub bands: Bands,
    pub bounds: Bounds,
    pub stripes: Stripes,
    pub row: i32,
    pub alive: usize,
}

pub struct Row {
    pub top: f64,
    pub first: usize,
    pub end: usize,
    pub active: usize,
    pub events: usize,
    pub outside: i32,
    spare_work: usize,
}

impl Row {
    pub fn new(top: f64) -> Self {
        Self {
            top,
            first: 0,
            end: 0,
            active: 0,
            events: 0,
            outside: 0,
            spare_work: MAX_CROSSING_WORK,
        }
    }
}

impl Rows {
    #[inline(never)]
    pub fn index(&mut self, count: usize, height: i32) {
        let Rows { tables, bounds, .. } = self;
        let edges = &self.bands.edges;
        let width = f64::from(self.bands.cells.width);
        let first = bounds.rows.first;
        let end = bounds.rows.end;
        tables
            .heads
            .first_items((end - first) as usize)
            .fill_bytes(EMPTY_BYTE);
        tables.position.first_items(count).fill_bytes(0);
        for edge in 0..count {
            let reach = edges.reach(edge, f64::from(first), f64::from(end));
            if !reach.is_some_and(|reach| reach.min_x < width) {
                continue;
            }
            let own = edges.rows(edge, height);
            let own_first = own.first.max(first);
            let own_end = own.end.min(end);
            if own_first >= own_end {
                continue;
            }
            let bucket = (own_first - first) as usize;
            tables.end_row.set(edge, own_end);
            tables.next.set(edge, tables.heads.get(bucket));
            tables.heads.set(bucket, edge as u32);
        }
        self.row = first;
        self.alive = 0;
    }

    pub fn advance(&mut self) -> i32 {
        while self.row < self.bounds.rows.end {
            let row = self.row;
            self.row += 1;
            self.enter(row);
            let edges = self.collect(f64::from(row));
            let paints = self.stripes.paints(row);
            if paints && edges > PAIR && edges < MIN_CROWD {
                self.order_edges(f64::from(row), edges);
            }
            let skipped = self.alive - edges;
            self.retire(row);
            if edges == 0 {
                if skipped > 0 {
                    charge(skipped as i32);
                }
                continue;
            }
            let columns = self.bounds.max_column - self.bounds.min_column;
            charge((skipped + edges * ROW_EDGE_WORK) as i32 + columns);
            if paints {
                self.paint(f64::from(row), edges);
                return row;
            }
        }
        NO_ROW
    }

    #[inline(always)]
    fn enter(&mut self, row: i32) {
        let bucket = (row - self.bounds.rows.first) as usize;
        let mut edge = self.tables.heads.get(bucket);
        while edge != NO_EDGE {
            self.tables.alive.set(self.alive, edge);
            self.alive += 1;
            edge = self.tables.next.get(edge as usize);
        }
    }

    #[inline(always)]
    fn collect(&self, top: f64) -> usize {
        let edges = &self.bands.edges;
        let width = f64::from(self.bands.cells.width);
        let mut count = 0;
        for index in 0..self.alive {
            let edge = self.tables.alive.get(index);
            if edges.touches(edge as usize, top, top + 1.0, width) {
                self.tables.ranges.edge.set(count, edge);
                count += 1;
            }
        }
        count
    }

    #[inline(always)]
    fn retire(&mut self, row: i32) {
        let mut kept = 0;
        for index in 0..self.alive {
            let edge = self.tables.alive.get(index);
            if self.tables.end_row.get(edge as usize) > row + 1 {
                self.tables.alive.set(kept, edge);
                kept += 1;
            }
        }
        self.alive = kept;
    }

    #[inline(always)]
    fn paint(&self, top: f64, edges: usize) {
        self.bands
            .cells
            .clear(self.bounds.min_column, self.bounds.max_column);
        if edges >= MIN_CROWD {
            let crowd = CrowdedRow {
                edges: self.tables.ranges.edge,
                edge_count: edges,
                top,
            };
            crowd.add(&self.bands);
            return;
        }
        if edges > PAIR {
            self.paint_groups(top, edges);
            return;
        }
        let mut row = Row::new(top);
        row.end = edges;
        self.list_events(&mut row);
        self.paint_group(&mut row);
    }

    #[inline(always)]
    pub fn paint_group(&self, row: &mut Row) {
        let edges = row.end - row.first;
        if edges <= MAX_EXACT_EDGES {
            let work = edges * self.count_bands(row);
            if work <= MAX_ROW_WORK && work * edges <= row.spare_work {
                row.spare_work -= work * edges;
                self.sweep(row);
                return;
            }
        }
        let sampled = SampledRow {
            edges: self.tables.ranges.edge.part(row.first, row.end),
            edge_count: edges,
            event_y: self.tables.events.y,
            event_count: row.events,
            top: row.top,
            outside: row.outside,
        };
        sampled.add(&self.bands);
    }

    #[inline(always)]
    pub fn list_events(&self, row: &mut Row) {
        let below = row.top + 1.0;
        row.active = 0;
        row.events = 0;
        for index in row.first..row.end {
            let edge = self.tables.ranges.edge.get(index);
            let y0 = self.bands.edges.y0.get(edge as usize);
            let y1 = self.bands.edges.y1.get(edge as usize);
            if y0 <= row.top {
                self.activate(row, edge);
            } else if y0 < below {
                self.add_event(row, y0, edge, true);
            }
            if y1 > row.top && y1 < below {
                self.add_event(row, y1, edge, false);
            }
        }
        sort(&self.tables.events, row.events);
    }

    #[inline(always)]
    fn add_event(&self, row: &mut Row, y: f64, edge: u32, starts: bool) {
        let events = &self.tables.events;
        events.y.set(row.events, y);
        events.edge.set(row.events, edge);
        events.starts.set(row.events, u32::from(starts));
        row.events += 1;
    }

    #[inline(always)]
    fn count_bands(&self, row: &Row) -> usize {
        let y = self.tables.events.y;
        1 + (1..row.events)
            .filter(|&index| y.get(index) != y.get(index - 1))
            .count()
    }

    #[inline(always)]
    fn sweep(&self, row: &mut Row) {
        let events = &self.tables.events;
        let below = row.top + 1.0;
        let mut top = row.top;
        let mut event = 0;
        while top < below {
            let mut bottom = below;
            if event < row.events {
                bottom = at_most(events.y.get(event), below);
            }
            if bottom > top && row.active > 0 {
                self.bands
                    .add(row.active, Band { top, bottom }, row.top, row.outside);
            }
            top = bottom;
            while event < row.events && events.y.get(event) <= top {
                let edge = events.edge.get(event);
                if events.starts.get(event) == 1 {
                    self.activate(row, edge);
                } else {
                    self.deactivate(row, edge);
                }
                event += 1;
            }
        }
    }

    #[inline(always)]
    fn activate(&self, row: &mut Row, edge: u32) {
        self.tables.position.set(edge as usize, row.active as u32);
        self.bands.active.set(row.active, edge);
        row.active += 1;
    }

    #[inline(always)]
    fn deactivate(&self, row: &mut Row, edge: u32) {
        let position = self.tables.position.get(edge as usize);
        if position as usize >= row.active {
            return;
        }
        row.active -= 1;
        let moved = self.bands.active.get(row.active);
        self.bands.active.set(position as usize, moved);
        self.tables.position.set(moved as usize, position);
    }
}
