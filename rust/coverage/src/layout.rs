use crate::band::{Bands, MAX_CROSSINGS};
use crate::cells::{BLOCK_CELLS, Cells};
use crate::edges::Edges;
use crate::groups::Ranges;
use crate::rows::{Events, RowTables};
use crate::runs::Runs;
use crate::table::Table;

const ALIGNMENT: u64 = 8;
const EVENTS_PER_EDGE: usize = 2;

unsafe extern "C" {
    static __heap_base: u8;
}

#[derive(Clone, Copy)]
pub struct Capacity {
    pub edges: usize,
    pub active: usize,
    pub width: usize,
    pub height: usize,
}

#[derive(Clone, Copy)]
pub struct Layout {
    pub bands: Bands,
    pub tables: RowTables,
    pub runs: Runs,
    pub end: u64,
}

struct Shelf {
    end: u64,
}

impl Shelf {
    fn table<Item: Copy>(&mut self, length: usize) -> Table<Item> {
        let table = Table::at(self.end as usize, length);
        let bytes = length as u64 * size_of::<Item>() as u64;
        self.end += bytes.next_multiple_of(ALIGNMENT);
        table
    }
}

impl Layout {
    #[inline(never)]
    pub fn new(capacity: Capacity) -> Self {
        let Capacity {
            edges,
            active,
            width,
            height,
        } = capacity;
        let blocks = width / BLOCK_CELLS + 1;
        let events = active * EVENTS_PER_EDGE;
        let start = (&raw const __heap_base) as u64;
        let mut shelf = Shelf {
            end: start.next_multiple_of(ALIGNMENT),
        };
        let bands = Bands {
            edges: Edges {
                x0: shelf.table(edges),
                y0: shelf.table(edges),
                x1: shelf.table(edges),
                y1: shelf.table(edges),
                direction: shelf.table(edges),
            },
            cells: Cells {
                area: shelf.table(blocks * BLOCK_CELLS),
                cover: shelf.table(blocks * BLOCK_CELLS),
                marks: shelf.table(blocks),
                width: 0,
            },
            even_odd: false,
            active: shelf.table(active),
            ordered: shelf.table(active),
            keys: shelf.table(active),
            top_x: shelf.table(active),
            bottom_x: shelf.table(active),
            splits: shelf.table(MAX_CROSSINGS),
        };
        let tables = RowTables {
            heads: shelf.table(height),
            next: shelf.table(edges),
            end_row: shelf.table(edges),
            position: shelf.table(edges),
            alive: shelf.table(active),
            ranges: Ranges {
                low: shelf.table(active),
                high: shelf.table(active),
                edge: shelf.table(active),
            },
            events: Events {
                y: shelf.table(events),
                edge: shelf.table(events),
                starts: shelf.table(events),
            },
        };
        let runs = Runs {
            words: shelf.table(Runs::capacity(width)),
        };
        Self {
            bands,
            tables,
            runs,
            end: shelf.end,
        }
    }

    pub fn clear(&self) {
        let cells = &self.bands.cells;
        cells.area.fill_bytes(0);
        cells.cover.fill_bytes(0);
        cells.marks.fill_bytes(0);
    }
}
