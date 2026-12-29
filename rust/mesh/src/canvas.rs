use crate::layout::{Layout, Shape};
use crate::stripes::Stripes;
use crate::triangle::{Corner, Triangle, TriangleRow, Window, centre};
use core::ops::Range;

const PIXEL_WORK: usize = 4;
const TRIANGLE_WORK: usize = 32;
const WORK_BATCH: usize = 1 << 16;
const PARAMETER_TOLERANCE: f64 = 1e-6;
const FIRST_GROUP: i32 = 1;
const COORDINATES: usize = 2;

#[link(wasm_import_module = "env")]
unsafe extern "C" {
    safe fn charge(units: i32);
}

pub struct Canvas {
    pub layout: Layout,
    pub shape: Shape,
    pub stripes: Stripes,
    pub painted: Window,
    group: i32,
    pending_work: usize,
}

#[derive(Clone, Copy)]
pub struct Vertices {
    pub a: usize,
    pub b: usize,
    pub c: usize,
}

impl Canvas {
    pub fn new(shape: Shape, stripes: Stripes) -> Self {
        Self {
            layout: Layout::new(&shape),
            shape,
            stripes,
            painted: Window {
                left: i32::MAX,
                top: i32::MAX,
                right: i32::MIN,
                bottom: i32::MIN,
            },
            group: FIRST_GROUP,
            pending_work: 0,
        }
    }

    pub fn begin_patch(&mut self) {
        self.group += 1;
    }

    pub fn flush(&mut self) {
        let units = self.pending_work as i32;
        self.pending_work = 0;
        charge(units);
    }

    #[inline(always)]
    fn work(&mut self, units: usize) {
        self.pending_work += units;
        if self.pending_work >= WORK_BATCH {
            self.flush();
        }
    }

    pub fn draw_strip(&mut self, above: usize, below: usize, cells: usize) {
        let stride = self.shape.vertex_values();
        for cell in 0..cells {
            let (a, b) = (above + cell * stride, above + (cell + 1) * stride);
            let (c, d) = (below + cell * stride, below + (cell + 1) * stride);
            if self.shape.patched {
                self.draw(Vertices { a, b, c: d });
                self.draw(Vertices { a, b: d, c });
            } else {
                self.draw(Vertices { a, b, c });
                self.draw(Vertices { a: b, b: c, c: d });
            }
        }
    }

    #[inline(never)]
    pub fn draw(&mut self, vertices: Vertices) {
        self.work(TRIANGLE_WORK);
        let Vertices { a, b, c } = vertices;
        let window = &self.shape.window;
        let corners = (self.corner(a), self.corner(b), self.corner(c));
        let Some(triangle) = Triangle::inside(window, corners.0, corners.1, corners.2) else {
            return;
        };
        self.work(triangle.reach.pixels() * PIXEL_WORK);
        for row in triangle.reach.top..triangle.reach.bottom {
            if self.stripes.paints(row) {
                self.draw_row(&triangle, vertices, row);
            }
        }
    }

    #[inline(always)]
    fn corner(&self, vertex: usize) -> Corner {
        let vertices = self.layout.vertices;
        Corner {
            x: vertices.get(vertex),
            y: vertices.get(vertex + 1),
        }
    }

    #[inline(always)]
    fn draw_row(&mut self, triangle: &Triangle, vertices: Vertices, row: i32) {
        let reach = &triangle.reach;
        let edges = triangle.in_row(row);
        let span = edges.span(reach.left, reach.right);
        if span.is_empty() {
            return;
        }
        self.mark(&span, row);
        let window = &self.shape.window;
        let start = (row - window.top) as usize * window.width();
        let first_pixel = start + (span.start - window.left) as usize;
        if self.shape.patched {
            self.shade_patch(first_pixel, span, vertices, &edges, triangle.area);
        } else {
            self.shade_triangle(first_pixel, span, vertices, &edges, triangle);
        }
    }

    #[inline(always)]
    fn mark(&mut self, span: &Range<i32>, row: i32) {
        let painted = &mut self.painted;
        painted.left = painted.left.min(span.start);
        painted.right = painted.right.max(span.end);
        painted.top = painted.top.min(row);
        painted.bottom = painted.bottom.max(row + 1);
    }

    #[inline(always)]
    fn shade_triangle(
        &self,
        first_pixel: usize,
        span: Range<i32>,
        vertices: Vertices,
        edges: &TriangleRow,
        Triangle { area, sign, .. }: &Triangle,
    ) {
        let Layout {
            values,
            vertices: table,
            owners,
            ..
        } = self.layout;
        let components = self.shape.components;
        let color = |vertex: usize| table.part(vertex + COORDINATES, components);
        let colors = (color(vertices.a), color(vertices.b), color(vertices.c));
        let (a, c) = (self.corner(vertices.a), self.corner(vertices.c));
        let (width, height) = (sign * (c.x - a.x), sign * (c.y - a.y));
        let fall = (edges.y - a.y) * width;
        let pixels = span.len();
        owners.part_mut(first_pixel, pixels).fill(self.group);
        let shaded = values.part_mut(first_pixel * components, pixels * components);
        let mut x = centre(span.start);
        for values in shaded.chunks_exact_mut(components) {
            let weight_b = ((x - a.x) * height - fall) / area;
            let weight_c = edges.first.side(x) / area;
            let weight_a = 1.0 - weight_b - weight_c;
            let corners = colors.0.iter().zip(colors.1).zip(colors.2);
            for (value, ((a, b), c)) in values.iter_mut().zip(corners) {
                *value = weight_a * a + weight_b * b + weight_c * c;
            }
            x += 1.0;
        }
    }

    #[inline(always)]
    fn shade_patch(
        &self,
        first_pixel: usize,
        span: Range<i32>,
        vertices: Vertices,
        edges: &TriangleRow,
        area: f64,
    ) {
        let table = self.layout.vertices;
        let parameters_at = |vertex: usize| {
            let from = vertex + COORDINATES;
            (table.get(from), table.get(from + 1))
        };
        let a = parameters_at(vertices.a);
        let b = parameters_at(vertices.b);
        let c = parameters_at(vertices.c);
        for (pixel, column) in (first_pixel..).zip(span) {
            let x = centre(column);
            let along_first = edges.first.side(x);
            let along_second = edges.second.side(x);
            let along_third = edges.third.side(x);
            let u = (along_second * a.0 + along_third * b.0 + along_first * c.0) / area;
            let v = (along_second * a.1 + along_third * b.1 + along_first * c.1) / area;
            self.shade_parameters(pixel, u, v);
        }
    }

    #[inline(always)]
    fn shade_parameters(&self, pixel: usize, u: f64, v: f64) {
        let Layout {
            owners,
            parameters,
            corners,
            values,
            ..
        } = self.layout;
        if owners.get(pixel) == self.group && is_hidden(parameters.get(pixel), u, v) {
            return;
        }
        let kept = [u as f32, v as f32];
        parameters.set(pixel, kept);
        let [u, v] = kept.map(f64::from);
        let components = self.shape.components;
        let start = pixel * components;
        for index in 0..components {
            let value = (1.0 - u) * (1.0 - v) * corners.get(index)
                + (1.0 - u) * v * corners.get(components + index)
                + u * v * corners.get(2 * components + index)
                + u * (1.0 - v) * corners.get(3 * components + index);
            values.set(start + index, value);
        }
        owners.set(pixel, self.group);
    }
}

#[inline(always)]
fn is_hidden([kept_u, kept_v]: [f32; 2], u: f64, v: f64) -> bool {
    let above = v - f64::from(kept_v);
    if above < -PARAMETER_TOLERANCE {
        return true;
    }
    above <= PARAMETER_TOLERANCE && u <= f64::from(kept_u)
}
