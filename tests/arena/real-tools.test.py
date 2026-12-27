import contextlib
import importlib
import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

import numpy as np

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

cache = importlib.import_module('real_cache')
measure = importlib.import_module('real-measure')
references = importlib.import_module('real-references')
annotations = importlib.import_module('real-annotations')


class FakeReales:
    JUECES = ('mupdf', 'pdfium', 'poppler', 'pdfkit')

    def __init__(self, index_path):
        self.JUZGADAS = str(index_path)

    def trio(self, judges, name):
        present = [judge for judge in self.JUECES[:3] if name in judges[judge]]
        return name if len(present) == 3 else None


def write_reference_cache(root, consensus, invalid=None):
    root = Path(root)
    index = root / 'index.json'
    index.write_text(json.dumps({'paginas': {'p': {}}}), encoding='utf-8')
    (root / 'consensus.json').write_text(json.dumps(consensus), encoding='utf-8')
    for judge in ('mupdf', 'pdfium', 'poppler'):
        blocks = np.zeros((2, 3, 3), dtype=np.uint8)
        if invalid == (judge, 'shape'):
            blocks = np.zeros((2, 3), dtype=np.uint8)
        if invalid == (judge, 'dtype'):
            blocks = np.zeros((2, 3, 3), dtype=np.float32)
        np.savez_compressed(root / f'{judge}.npz', p=blocks)
    return FakeReales(index)


class SharedReferenceValidationTests(unittest.TestCase):
    def test_valida_una_cache_correcta(self):
        with tempfile.TemporaryDirectory() as temp:
            reales = write_reference_cache(temp, ['p'])
            judges, consensus, names = cache.validate_references(temp, reales)
            self.assertEqual(sorted(judges), ['mupdf', 'pdfium', 'pdfkit', 'poppler'])
            self.assertEqual(consensus, ['p'])
            self.assertEqual(names, ['p'])
            self.assertEqual(references.verify_references(temp, reales), 0)
            loaded_judges, loaded_consensus = measure.load_references(temp, reales)
            self.assertEqual(loaded_consensus, ['p'])
            self.assertIn('p', loaded_judges['mupdf'])

    def test_falla_con_consenso_vacio(self):
        with tempfile.TemporaryDirectory() as temp:
            reales = write_reference_cache(temp, [])
            with self.assertRaisesRegex(SystemExit, 'vacío'):
                cache.validate_references(temp, reales)
            with self.assertRaisesRegex(SystemExit, 'vacío'):
                references.verify_references(temp, reales)
            with self.assertRaisesRegex(SystemExit, 'vacío'):
                measure.load_references(temp, reales)

    def test_falla_con_forma_invalida_en_cualquier_juez(self):
        with tempfile.TemporaryDirectory() as temp:
            reales = write_reference_cache(temp, ['p'], invalid=('poppler', 'shape'))
            with self.assertRaisesRegex(SystemExit, 'forma o tipo'):
                cache.validate_references(temp, reales)
            with self.assertRaisesRegex(SystemExit, 'forma o tipo'):
                references.verify_references(temp, reales)
            with self.assertRaisesRegex(SystemExit, 'forma o tipo'):
                measure.load_references(temp, reales)

    def test_falla_con_tipo_invalido_en_cualquier_juez(self):
        with tempfile.TemporaryDirectory() as temp:
            reales = write_reference_cache(temp, ['p'], invalid=('pdfium', 'dtype'))
            with self.assertRaisesRegex(SystemExit, 'forma o tipo'):
                cache.validate_references(temp, reales)

    def test_falla_si_el_consenso_no_coincide_con_reales_trio(self):
        with tempfile.TemporaryDirectory() as temp:
            reales = write_reference_cache(temp, ['p'])
            reales.trio = lambda judges, name: None
            with self.assertRaisesRegex(SystemExit, 'no coincide con reales.trio'):
                cache.validate_references(temp, reales)

    def test_falla_si_falta_un_npz(self):
        with tempfile.TemporaryDirectory() as temp:
            reales = write_reference_cache(temp, ['p'])
            (Path(temp) / 'poppler.npz').unlink()
            with self.assertRaisesRegex(SystemExit, 'falta la caché de referencias'):
                cache.validate_references(temp, reales)


class MeasureTests(unittest.TestCase):
    def test_detecta_errores_windows_como_cierre(self):
        self.assertTrue(measure.is_crash_returncode(-1))
        self.assertTrue(measure.is_crash_returncode(0x80000000))
        self.assertTrue(measure.is_crash_returncode(0xC0000005))
        self.assertTrue(measure.is_crash_returncode(0xFFFFFFFF))
        self.assertFalse(measure.is_crash_returncode(0))
        self.assertFalse(measure.is_crash_returncode(1))
        self.assertFalse(measure.is_crash_returncode(0x7FFFFFFF))

    def test_timeout_de_tarteso_sigue_en_25_segundos(self):
        self.assertEqual(measure.TIMEOUT_SECONDS, 25)

    def run_corrupt_ppm(self, returncode):
        class FakeArena:
            def leer_ppm(self, path):
                raise ValueError('PPM truncado o parcial')

        class FakeMeasureReales:
            def __init__(self):
                self.arena = FakeArena()
                self.seen = []

            def juzgar(self, lector, nombre, clase, bloques, jueces):
                self.seen.append((clase, bloques))
                if clase:
                    return clase
                return 'error' if bloques is None else 'bien'

        def fake_run(command, **kwargs):
            Path(kwargs['cwd'], 'r_p1.ppm').write_bytes(b'P6\n2 2\n255\n\x00')
            return SimpleNamespace(returncode=returncode, stderr=b'aviso', stdout=b'')

        reales = FakeMeasureReales()
        job = ('pagina', 'pagina.pdf', 'binario', 25, {}, reales)
        with mock.patch.object(measure.subprocess, 'run', side_effect=fake_run):
            name, result, message = measure.measure_page(job)
        self.assertEqual(name, 'pagina')
        return result, message, reales.seen

    def test_un_ppm_corrupto_clasifica_error_sin_abortar(self):
        result, message, seen = self.run_corrupt_ppm(0)
        self.assertEqual(result, 'error')
        self.assertEqual(seen, [('error', None)])
        self.assertIn('PPM', message)

    def test_un_ppm_corrupto_con_cierre_windows_clasifica_cierre(self):
        result, message, seen = self.run_corrupt_ppm(0xC0000005)
        self.assertEqual(result, 'cierre')
        self.assertEqual(seen, [('cierre', None)])
        self.assertIn('PPM', message)


class ReferenceErrorTests(unittest.TestCase):
    def test_timeout_de_poppler_al_generar_referencias_es_120_segundos(self):
        self.assertEqual(references.TIMEOUT_SECONDS, 120)

    def test_el_error_conserva_la_ruta_larga_sin_truncar(self):
        long_path = '/datos/' + '/'.join(f'carpeta{i}' for i in range(30)) + '/bug_jpx.pdf'
        message = references.render_error_message(OSError(f'no se pudo leer {long_path}'))
        self.assertIn(long_path, message)
        self.assertGreater(len(message), 200)

    def test_el_error_de_poppler_incluye_stderr(self):
        error = subprocess.CalledProcessError(1, ['pdftoppm'], stderr=b'fallo de poppler')
        message = references.render_error_message(error)
        self.assertIn('fallo de poppler', message)


class AnnotationTests(unittest.TestCase):
    def test_si_falla_pymupdf_avisa_y_sigue_sin_atribuir_diferencia(self):
        with tempfile.TemporaryDirectory() as temp:
            pdfs = Path(temp)
            (pdfs / 'a.pdf').write_bytes(b'x')
            (pdfs / 'b.pdf').write_bytes(b'x')

            def fake_compare(path, reales):
                if path.stem == 'a':
                    raise RuntimeError('PyMuPDF no pudo dibujar a.pdf')
                return {'different': True, 'distinct': 0.1, 'ink': 0.5}

            stderr = io.StringIO()
            with mock.patch.object(annotations, 'compare_page', side_effect=fake_compare):
                with contextlib.redirect_stderr(stderr):
                    results, failed = annotations.collect_annotations(['a', 'b'], pdfs, object())
            self.assertEqual(failed, 1)
            self.assertIs(results['a']['different'], False)
            self.assertIn('error', results['a'])
            self.assertIn('PyMuPDF', results['a']['error'])
            self.assertIs(results['b']['different'], True)
            self.assertIn('a', stderr.getvalue())
            self.assertIn('PyMuPDF', stderr.getvalue())


if __name__ == '__main__':
    unittest.main()
