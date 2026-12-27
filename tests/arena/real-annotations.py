#!/usr/bin/env python3
import argparse
import json
import sys
from pathlib import Path

import numpy as np
import pymupdf

PAGE_SIDE = 800
BLOCK = 8


def fail(message):
    raise SystemExit(message)


def load_reales(arena_dir):
    arena = Path(arena_dir).resolve()
    medir = arena / 'medir'
    if not (medir / 'reales.py').is_file() or not (medir / 'arena.py').is_file():
        fail(f'no parece un clon de la arena con medir/reales.py y medir/arena.py: {arena}')
    sys.path.insert(0, str(medir))
    sys.path.insert(0, str(arena))
    import reales
    return reales


def read_json(path_text, label):
    path = Path(path_text).resolve()
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except Exception as error:
        fail(f'no se pudo leer {label} ({path}): {error}')


def problems_of(diagnostics, name):
    value = diagnostics.get(name)
    if not isinstance(value, list) or len(value) != 3:
        fail(f'falta o es inválido el diagnóstico de {name}')
    problems = value[2]
    if not isinstance(problems, list) or not all(isinstance(item, str) for item in problems):
        fail(f'lista de problemas inválida en el diagnóstico de {name}')
    return problems


def blocks_for(path, annots):
    with pymupdf.open(path) as doc:
        page = doc[0]
        scale = PAGE_SIDE / max(page.rect.width, page.rect.height)
        picture = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale), alpha=False, annots=annots)
        pixels = np.frombuffer(picture.samples, dtype=np.uint8).reshape(
            picture.height, picture.width, 3
        )
        h = pixels.shape[0] // BLOCK
        w = pixels.shape[1] // BLOCK
        return (
            pixels[: h * BLOCK, : w * BLOCK]
            .reshape(h, BLOCK, w, BLOCK, 3)
            .mean((1, 3))
            .round()
            .astype(np.uint8)
        )


def compare_page(pdf_path, reales):
    with_annotations = blocks_for(pdf_path, True)
    without_annotations = blocks_for(pdf_path, False)
    distinct = reales.distintos(with_annotations, without_annotations)
    ink = reales.tinta(with_annotations, without_annotations)
    coinciden = reales.coinciden(with_annotations, without_annotations)
    return {
        'different': not coinciden,
        'distinct': distinct,
        'ink': ink,
    }


def collect_annotations(candidates, pdfs, reales):
    results = {}
    failed = 0
    for name in candidates:
        pdf_path = pdfs / f'{name}.pdf'
        if not pdf_path.is_file():
            fail(f'falta el PDF de {name}: {pdf_path}')
        try:
            results[name] = compare_page(pdf_path, reales)
        except Exception as error:
            print(
                f'{name}: no se pudo comprobar con PyMuPDF: {error}',
                file=sys.stderr,
                flush=True,
            )
            results[name] = {
                'different': False,
                'distinct': 0.0,
                'ink': 0.0,
                'error': str(error),
            }
            failed += 1
    return results, failed


def main():
    parser = argparse.ArgumentParser(
        description='Detecta anotaciones en páginas fallidas sin avisos comparando PyMuPDF con y sin ellas.'
    )
    parser.add_argument('--arena', required=True, help='clon de la arena en el commit fijado')
    parser.add_argument('--pdfs', required=True, help='carpeta test/pdfs de pdf.js')
    parser.add_argument('--score', required=True, help='real-score.json de la medición')
    parser.add_argument('--diagnostics', required=True, help='diagnostics.json de la medición')
    parser.add_argument('--out', required=True, help='fichero JSON con la comparación por página')
    args = parser.parse_args()
    reales = load_reales(args.arena)
    pymupdf.TOOLS.mupdf_display_warnings(False)
    pymupdf.TOOLS.mupdf_display_errors(False)
    score = read_json(args.score, 'las puntuaciones')
    diagnostics = read_json(args.diagnostics, 'los diagnósticos')
    if not isinstance(score, dict) or not isinstance(diagnostics, dict):
        fail('las puntuaciones y los diagnósticos deben ser objetos JSON')
    pdfs = Path(args.pdfs).resolve()
    if not pdfs.is_dir():
        fail(f'no existe el directorio de PDFs: {pdfs}')
    candidates = []
    for name in sorted(score):
        value = score[name]
        if not isinstance(value, list) or not value:
            fail(f'puntuación mal formada para {name}')
        if value[0] == 'bien':
            continue
        if not problems_of(diagnostics, name):
            candidates.append(name)
    results, failed = collect_annotations(candidates, pdfs, reales)
    out = Path(args.out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(results, ensure_ascii=False), encoding='utf-8')
    different = sum(1 for result in results.values() if result['different'])
    print(f'Páginas sin avisos comprobadas: {len(results) - failed}')
    if failed:
        print(f'Páginas sin avisos no comprobadas: {failed}')
    print(f'Con diferencia al quitar anotaciones: {different}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
