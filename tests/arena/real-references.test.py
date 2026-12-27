import argparse
import importlib
import json
import tempfile
from pathlib import Path
from types import SimpleNamespace

references = importlib.import_module('real-references')


def check_page_consensus():
    parser = argparse.ArgumentParser()
    parser.add_argument('--arena', required=True)
    parser.add_argument('--pdfs', required=True)
    parser.add_argument('--pdftoppm')
    parser.add_argument('--refs', required=True)
    args = parser.parse_args()
    arena, reales = references.load_reales(args.arena)
    name = json.loads((Path(args.refs) / 'consensus.json').read_text(encoding='utf-8'))[0]
    with tempfile.TemporaryDirectory() as temp:
        index = Path(temp) / 'index.json'
        index.write_text(json.dumps({'paginas': {name: {}}}), encoding='utf-8')
        subset = SimpleNamespace(JUZGADAS=index, JUECES=reales.JUECES, trio=reales.trio)
        args.refs = temp
        references.build_references(args, arena, subset)
        references.verify_references(temp, subset)
        consensus = json.loads((Path(temp) / 'consensus.json').read_text(encoding='utf-8'))
        if consensus != [name]:
            raise AssertionError(f'No se reprodujo el consenso para {name}')


if __name__ == '__main__':
    check_page_consensus()
