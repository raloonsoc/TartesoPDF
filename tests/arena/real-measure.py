#!/usr/bin/env python3
import argparse
import collections
import concurrent.futures
import json
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

from real_cache import validate_references

PAGE_SIDE = 800
BLOCK = 8
TIMEOUT_SECONDS = 25
WORKERS = 4
WINDOWS_CRASH_RETURNCODE = 0x80000000
CLASS_ORDER = ('bien', 'mal', 'blanco', 'error', 'cierre', 'cuelgue')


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


def load_references(refs_dir, reales):
    judges, consensus, pages = validate_references(refs_dir, reales)
    print(
        f'Referencias: {len(pages)} páginas en el índice, '
        f'{len(consensus)} con consenso de {len(reales.JUECES[:3])} jueces'
    )
    return judges, consensus


def is_crash_returncode(returncode):
    return returncode < 0 or returncode >= WINDOWS_CRASH_RETURNCODE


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


def measure_page(job):
    name, pdf_text, exe_text, timeout, judges, reales = job
    with tempfile.TemporaryDirectory() as temp:
        blocks = None
        reason = None
        message = ''
        try:
            process = subprocess.run(
                [exe_text, pdf_text, str(PAGE_SIDE), 'r', '1'],
                capture_output=True,
                timeout=timeout,
                cwd=temp,
            )
            message = process.stderr.decode('utf-8', 'replace')[:260]
            if is_crash_returncode(process.returncode):
                reason = 'cierre'
            ppm = Path(temp) / 'r_p1.ppm'
            if ppm.exists():
                try:
                    pixels = reales.arena.leer_ppm(str(ppm))
                    h = pixels.shape[0] // BLOCK
                    w = pixels.shape[1] // BLOCK
                    if h and w:
                        blocks = reduce_blocks(pixels)
                    elif reason is None:
                        reason = 'error'
                        message += ' PPM inválido: sin bloques'
                except Exception as error:
                    if reason is None:
                        reason = 'error'
                    message += f' PPM inválido: {error}'
            else:
                message += process.stdout.decode('utf-8', 'replace')[-200:]
        except subprocess.TimeoutExpired:
            reason = 'cuelgue'
        return name, reales.juzgar('tartesopdf', name, reason, blocks, judges), message


def main():
    parser = argparse.ArgumentParser(
        description='Ejecuta el binario en frío sobre las páginas con consenso y anota su clase.'
    )
    parser.add_argument('--arena', required=True, help='clon de la arena en el commit fijado')
    parser.add_argument('--pdfs', required=True, help='carpeta test/pdfs de pdf.js')
    parser.add_argument('--refs', required=True, help='carpeta externa de la caché de referencias')
    parser.add_argument('--binary', required=True, help='binario compilado de TartesoPDF')
    parser.add_argument('--out', required=True, help='fichero JSON de puntuaciones por página')
    args = parser.parse_args()
    reales = load_reales(args.arena)
    judges, consensus = load_references(args.refs, reales)
    pdfs = Path(args.pdfs).resolve()
    if not pdfs.is_dir():
        fail(f'no existe el directorio de PDFs: {pdfs}')
    missing_pdfs = [name for name in consensus if not (pdfs / f'{name}.pdf').is_file()]
    if missing_pdfs:
        fail(f'faltan {len(missing_pdfs)} PDFs en {pdfs}, como {missing_pdfs[0]}.pdf')
    binary = Path(args.binary).resolve()
    if not binary.is_file():
        fail(f'no existe el binario: {binary}')
    jobs = [
        (name, str(pdfs / f'{name}.pdf'), str(binary), TIMEOUT_SECONDS, judges, reales)
        for name in consensus
    ]
    report = {}
    with concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
        for name, result in zip(consensus, pool.map(measure_page, jobs)):
            report[name] = [result[1], result[2]]
    out = Path(args.out).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(report, ensure_ascii=False), encoding='utf-8')
    counts = collections.Counter(value[0] for value in report.values())
    summary = ', '.join(f'{name} {counts.get(name, 0)}' for name in CLASS_ORDER)
    print(f'Páginas medidas: {len(report)}')
    print(f'Clases: {summary}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
