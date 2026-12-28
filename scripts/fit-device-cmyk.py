"""Ajusta la conversión de DeviceCMYK a lo que dibujan otros lectores. Véase docs/cmyk.md."""

import argparse
import itertools
import os
import subprocess
import tempfile

import numpy as np
import pymupdf
import pypdfium2

LEVELS = (0, 63, 127, 191, 255)
COLORS_PER_SIDE = 32
CELL = 25
SIDE = COLORS_PER_SIDE * CELL
RANDOM_COLORS = COLORS_PER_SIDE**2 - len(LEVELS) ** 4
SEED = 1
DEGREE = 4
ANCHOR_WEIGHT = 30


def grid_colors():
    lattice = list(itertools.product(LEVELS, repeat=4))
    extra = np.random.default_rng(SEED).integers(0, 256, (RANDOM_COLORS, 4))
    return np.array(lattice + extra.tolist())


def write_grid_pdf(path, colors):
    squares = "".join(
        "%f %f %f %f k %d %d %d %d re f\n"
        % (*(color / 255), index % COLORS_PER_SIDE * CELL,
           SIDE - CELL - index // COLORS_PER_SIDE * CELL, CELL, CELL)
        for index, color in enumerate(colors)
    ).encode()
    objects = [
        b"<</Type/Catalog/Pages 2 0 R>>",
        b"<</Type/Pages/Kids[3 0 R]/Count 1>>",
        b"<</Type/Page/Parent 2 0 R/MediaBox[0 0 %d %d]/Contents 4 0 R>>" % (SIDE, SIDE),
        b"<</Length %d>>stream\n%s\nendstream" % (len(squares), squares),
    ]
    data = b"%PDF-1.7\n"
    offsets = []
    for number, body in enumerate(objects, 1):
        offsets.append(len(data))
        data += b"%d 0 obj\n%s\nendobj\n" % (number, body)
    xref = len(data)
    data += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objects) + 1)
    data += b"".join(b"%010d 00000 n \n" % offset for offset in offsets)
    data += b"trailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n" % (len(objects) + 1, xref)
    with open(path, "wb") as file:
        file.write(data)


def read_png(path):
    pixmap = pymupdf.Pixmap(path)
    return np.frombuffer(pixmap.samples, np.uint8).reshape(pixmap.height, pixmap.width, pixmap.n)


def read_ppm(path):
    with open(path, "rb") as file:
        _, width, height, _, pixels = file.read().split(None, 4)
    size = int(width) * int(height) * 3
    return np.frombuffer(pixels, np.uint8, size).reshape(int(height), int(width), 3)


def render_judges(pdf, directory, pdfkit):
    pixmap = pymupdf.open(pdf)[0].get_pixmap()
    pages = [np.frombuffer(pixmap.samples, np.uint8).reshape(pixmap.height, pixmap.width, pixmap.n)]
    pages.append(pypdfium2.PdfDocument(pdf)[0].render(scale=1).to_numpy()[:, :, 2::-1])
    poppler = os.path.join(directory, "poppler")
    subprocess.run(["pdftoppm", "-r", "72", "-png", "-singlefile", pdf, poppler], check=True)
    pages.append(read_png(poppler + ".png"))
    if pdfkit:
        prefix = os.path.join(directory, "pdfkit")
        subprocess.run([pdfkit, pdf, str(SIDE), prefix, "1"], check=True, capture_output=True)
        written = next(name for name in os.listdir(directory) if name.startswith("pdfkit"))
        reader = read_png if written.endswith(".png") else read_ppm
        pages.append(reader(os.path.join(directory, written)))
    return pages


def sample(page, count):
    middle = CELL // 2
    return np.array([
        page[index // COLORS_PER_SIDE * CELL + middle, index % COLORS_PER_SIDE * CELL + middle, :3]
        for index in range(count)
    ], float)


def fit(colors, target):
    exponents = [e for e in itertools.product(range(DEGREE + 1), repeat=4) if 0 < sum(e) <= DEGREE]
    values = colors / 255
    basis = np.stack([np.prod(values ** np.array(e), 1) for e in exponents], 1)
    lattice = len(LEVELS) ** 4
    rows = basis[:lattice]
    goal = target[:lattice] - 255
    full = np.ones((1, len(exponents)))
    rows = np.vstack([rows, full * ANCHOR_WEIGHT])
    goal = np.vstack([goal, np.full((1, 3), -255 * ANCHOR_WEIGHT)])
    weights = np.linalg.lstsq(rows, goal, rcond=None)[0]
    return np.vstack([np.full((1, 3), 255.0), weights]), np.clip(255 + basis @ weights, 0, 255)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--pdfkit", help="binario que dibuja con PDFKit: PDF LADO PREFIJO PÁGINA")
    options = parser.parse_args()
    colors = grid_colors()
    with tempfile.TemporaryDirectory() as directory:
        pdf = os.path.join(directory, "grid.pdf")
        write_grid_pdf(pdf, colors)
        judges = [sample(page, len(colors)) for page in render_judges(pdf, directory, options.pdfkit)]
    coefficients, fitted = fit(colors, np.median(np.stack(judges), 0))
    nearest = np.min([np.abs(np.round(fitted) - judge).max(1) for judge in judges], 0)
    print("// jueces: %d, distancia al más cercano: media %.1f, máxima %.0f"
          % (len(judges), nearest.mean(), nearest.max()))
    for row in coefficients:
        print("  [%s]," % ", ".join("%g" % round(value, 2) for value in row))


if __name__ == "__main__":
    main()
