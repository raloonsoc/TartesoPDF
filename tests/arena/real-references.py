#!/usr/bin/env python3
import argparse
import concurrent.futures
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from real_cache import (
    load_corpus_names,
    validate_reference_blocks,
    validate_references,
)

PAGE_SIDE = 800
BLOCK = 8
TIMEOUT_SECONDS = 120
WORKERS = 3
POPPLER_OPTIONS = ('-singlefile', '-cropbox', '-scale-to', '800', '-aa', 'yes', '-aaVector', 'yes')


def fail(message):
    raise SystemExit(message)


def load_reales(arena_dir):
    arena = Path(arena_dir).resolve()
    medir = arena / 'medir'
    corpus = medir / 'reales_corpus.json'
    if not (medir / 'reales.py').is_file() or not (medir / 'arena.py').is_file():
        fail(f'no parece un clon de la arena con medir/reales.py y medir/arena.py: {arena}')
    if not corpus.is_file():
        fail(f'falta el índice de páginas juzgadas de la arena: {corpus}')
    sys.path.insert(0, str(medir))
    sys.path.insert(0, str(arena))
    import reales
    return arena, reales


def load_names(reales):
    return load_corpus_names(reales)


def reduce_blocks(pixels):
    h = pixels.shape[0] // BLOCK
    w = pixels.shape[1] // BLOCK
    return (
        pixels[: h * BLOCK, : w * BLOCK]
        .reshape(h, BLOCK, w, BLOCK, 3)
        .mean((1, 3))
        .round()
        .astype(np.uint8)
    )


def render_error_message(error):
    message = f'{type(error).__name__}: {error}'
    stderr = getattr(error, 'stderr', None)
    if stderr:
        if isinstance(stderr, (bytes, bytearray)):
            detail = stderr.decode('utf-8', 'replace').strip()
        else:
            detail = str(stderr).strip()
        if detail:
            message += f' | stderr: {detail}'
    return message


def find_poppler(path_value):
    if path_value:
        poppler = Path(path_value).resolve()
        if not poppler.is_file():
            fail(f'no existe pdftoppm en {poppler}')
        return str(poppler)
    found = shutil.which('pdftoppm')
    if found is None:
        fail('falta pdftoppm: indica --pdftoppm RUTA o ponlo en el PATH')
    return found


def render_judges(job):
    name, pdf_text, arena_text, poppler_text = job
    import pymupdf
    import pypdfium2 as pdfium
    arena = Path(arena_text)
    sys.path.insert(0, str(arena / 'medir'))
    sys.path.insert(0, str(arena))
    import reales

    pymupdf.TOOLS.mupdf_display_warnings(False)
    pymupdf.TOOLS.mupdf_display_errors(False)
    path = Path(pdf_text)
    out = {}
    try:
        with pymupdf.open(path) as doc:
            page = doc[0]
            scale = PAGE_SIDE / max(page.rect.width, page.rect.height)
            picture = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False)
            pixels = np.frombuffer(picture.samples, dtype=np.uint8).reshape(
                picture.height, picture.width, 3
            )
            out['mupdf'] = reduce_blocks(pixels)
        with pdfium.PdfDocument(path) as doc:
            page = doc[0]
            width, height = page.get_size()
            scale = PAGE_SIDE / max(width, height)
            width = max(1, int(scale * width + 0.5))
            height = max(1, int(scale * height + 0.5))
            raw = pdfium.raw
            bitmap = pdfium.PdfBitmap.new_native(width, height, raw.FPDFBitmap_BGRx)
            raw.FPDFBitmap_FillRect(bitmap, 0, 0, width, height, 0xFFFFFFFF)
            raw.FPDF_RenderPageBitmap(bitmap, page, 0, 0, width, height, 0, raw.FPDF_ANNOT)
            out['pdfium'] = reduce_blocks(bitmap.to_numpy()[:, :, 2::-1])
            bitmap.close()
        with tempfile.TemporaryDirectory() as temp:
            subprocess.run(
                [poppler_text, *POPPLER_OPTIONS, str(path), 'p'],
                cwd=temp,
                timeout=TIMEOUT_SECONDS,
                capture_output=True,
                check=True,
            )
            out['poppler'] = reduce_blocks(reales.arena.leer_ppm(str(Path(temp) / 'p.ppm')))
    except Exception as error:
        print(f'{name}: {render_error_message(error)}', flush=True)
    return name, out


def verify_references(refs_dir, reales):
    _, consensus, names = validate_references(refs_dir, reales)
    print(f'Referencias válidas: {len(names)} páginas en el índice, '
          f'{len(consensus)} con consenso de {len(reales.JUECES[:3])} jueces')
    return 0


def build_references(args, arena, reales):
    if not args.pdfs:
        fail('falta --pdfs DIRECTORIO con los PDFs de pdf.js')
    pdfs = Path(args.pdfs).resolve()
    if not pdfs.is_dir():
        fail(f'no existe el directorio de PDFs: {pdfs}')
    names = load_names(reales)
    missing_pdfs = [name for name in names if not (pdfs / f'{name}.pdf').is_file()]
    if missing_pdfs:
        fail(f'faltan {len(missing_pdfs)} PDFs en {pdfs}, como {missing_pdfs[0]}.pdf')
    poppler = find_poppler(args.pdftoppm)
    refs = Path(args.refs).resolve()
    refs.mkdir(parents=True, exist_ok=True)
    judges = {judge: {} for judge in reales.JUECES}
    jobs = [
        (name, str(pdfs / f'{name}.pdf'), str(arena), poppler)
        for name in names
    ]
    with concurrent.futures.ProcessPoolExecutor(WORKERS) as pool:
        for name, result in pool.map(render_judges, jobs):
            for judge, blocks in result.items():
                judges[judge][name] = blocks
    good = [name for name in names if reales.trio(judges, name)]
    if not good:
        fail('el consenso de referencias está vacío: no se guarda la caché')
    validate_reference_blocks(judges, good, reales)
    for judge in reales.JUECES[:3]:
        np.savez_compressed(refs / f'{judge}.npz', **judges[judge])
    (refs / 'consensus.json').write_text(json.dumps(good), encoding='utf-8')
    counts = ', '.join(f'{judge} {len(judges[judge])}' for judge in reales.JUECES[:3])
    print(f'Bloques guardados por juez: {counts}')
    print(f'Consenso: {len(good)} de {len(names)} páginas')
    return 0


def main():
    parser = argparse.ArgumentParser(
        description='Genera o verifica la caché externa de referencias de PDFs reales.'
    )
    parser.add_argument('--arena', required=True, help='clon de la arena en el commit fijado')
    parser.add_argument('--refs', required=True, help='carpeta externa de la caché de referencias')
    parser.add_argument('--pdfs', help='carpeta test/pdfs de pdf.js')
    parser.add_argument('--pdftoppm', help='ejecutable pdftoppm de Poppler')
    parser.add_argument('--verify', action='store_true', help='valida la caché sin regenerarla')
    args = parser.parse_args()
    arena, reales = load_reales(args.arena)
    if args.verify:
        return verify_references(args.refs, reales)
    return build_references(args, arena, reales)


if __name__ == '__main__':
    sys.exit(main())
