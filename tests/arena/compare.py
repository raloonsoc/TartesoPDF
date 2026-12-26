#!/usr/bin/env python3
import json
import os
import sys


def compare_page(arena, corrientes, number, own_path, reference_path, threshold):
    if not os.path.exists(own_path):
        return {"pagina": number, "clase": "error", "distintos": None}
    try:
        own = arena.leer_ppm(own_path)
    except Exception:
        return {"pagina": number, "clase": "error", "distintos": None}
    reference = arena.leer_ppm(reference_path)
    a, b = arena.encajar_como(own, reference)
    if a.shape != b.shape:
        return {"pagina": number, "clase": "mal", "distintos": 100.0}
    distinct = corrientes.distintos(a, b)
    if distinct <= threshold:
        page_class = "bien"
    elif corrientes.bloques(a).std((0, 1)).max() < 1:
        page_class = "blanco"
    else:
        page_class = "mal"
    return {"pagina": number, "clase": page_class, "distintos": round(100 * distinct, 2)}


def main():
    if len(sys.argv) != 4:
        raise SystemExit("uso: compare.py RUTA_ARENA CORPUS PPM")
    arena_path, corpus, ppms = sys.argv[1:]
    sys.path.insert(0, os.path.join(arena_path, "medir"))
    sys.path.insert(0, arena_path)
    import arena
    import corrientes
    with open(os.path.join(corpus, "indice.json"), encoding="utf-8") as handle:
        index = json.load(handle)
    for number, page in enumerate(index["paginas"]):
        own_path = os.path.join(ppms, "p%02d.ppm" % number)
        reference_path = os.path.join(corpus, "p%02d.ppm" % number)
        row = compare_page(arena, corrientes, number, own_path, reference_path, page["umbral"])
        print(json.dumps(row, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
