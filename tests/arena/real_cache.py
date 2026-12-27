import json
from pathlib import Path

import numpy as np


def fail(message):
    raise SystemExit(message)


def load_corpus_names(reales):
    corpus = Path(reales.JUZGADAS)
    if not corpus.is_file():
        fail(f'falta el índice de páginas juzgadas de la arena: {corpus}')
    try:
        raw = json.loads(corpus.read_text(encoding='utf-8'))
    except Exception as error:
        fail(f'no se pudo leer el índice de páginas juzgadas ({corpus}): {error}')
    pages = raw.get('paginas') if isinstance(raw, dict) else None
    if not isinstance(pages, dict) or not pages:
        fail(f'índice de páginas juzgadas inválido: {corpus}')
    return sorted(pages)


def load_reference_judges(refs_dir, reales):
    refs = Path(refs_dir).resolve()
    judges = {}
    for judge in reales.JUECES[:3]:
        path = refs / f'{judge}.npz'
        if not path.is_file():
            fail(f'falta la caché de referencias {path}')
        try:
            judges[judge] = dict(np.load(path, allow_pickle=False))
        except Exception as error:
            fail(f'no se pudo leer {path}: {error}')
    judges['pdfkit'] = {}
    consensus_path = refs / 'consensus.json'
    if not consensus_path.is_file():
        fail(f'falta el consenso de referencias {consensus_path}')
    try:
        consensus = json.loads(consensus_path.read_text(encoding='utf-8'))
    except Exception as error:
        fail(f'no se pudo leer {consensus_path}: {error}')
    if not isinstance(consensus, list) or not all(isinstance(name, str) for name in consensus):
        fail(f'{consensus_path} debe ser una lista de nombres de página')
    if not consensus:
        fail(f'el consenso de referencias está vacío: {consensus_path}')
    return judges, consensus


def validate_reference_blocks(judges, consensus, reales):
    if not consensus:
        fail('el consenso de referencias está vacío')
    for name in consensus:
        for judge in reales.JUECES[:3]:
            if name not in judges[judge]:
                fail(f'falta el bloque de {name} en {judge}.npz')
            blocks = judges[judge][name]
            if (
                blocks.ndim != 3
                or blocks.shape[0] <= 0
                or blocks.shape[1] <= 0
                or blocks.shape[2] != 3
                or blocks.dtype != np.uint8
            ):
                fail(
                    f'bloques con forma o tipo inválidos en {judge}.npz para {name}: '
                    f'{blocks.shape} {blocks.dtype}'
                )


def validate_references(refs_dir, reales, names=None):
    judges, consensus = load_reference_judges(refs_dir, reales)
    corpus_names = load_corpus_names(reales) if names is None else sorted(names)
    missing = sorted(set(consensus) - set(corpus_names))
    if missing:
        fail(f'el consenso incluye páginas que no están en el índice de la arena: {missing[:3]}')
    expected = [name for name in corpus_names if reales.trio(judges, name)]
    if consensus != expected:
        extra = sorted(set(consensus) - set(expected))
        absent = sorted(set(expected) - set(consensus))
        fail(
            'consensus.json no coincide con reales.trio sobre los npz: '
            f'faltan {absent[:3]}, sobran {extra[:3]}'
        )
    validate_reference_blocks(judges, consensus, reales)
    return judges, consensus, corpus_names
