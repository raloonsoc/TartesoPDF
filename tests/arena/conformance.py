#!/usr/bin/env python3
import json
import os
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

INVENTORY_FLAG = "--solo-inventario"
FUZZ_CASES_AT_ARENA_3377830E = 150


def emit(record):
    print(json.dumps(record, ensure_ascii=False), flush=True)


def last_line(lines):
    return lines[-1] if lines else None


def require(path, command):
    if not os.path.exists(path):
        raise SystemExit("falta %s: genéralo desde el clon de la arena con\n  %s" % (path, command))


def conformance_cases(arena, root):
    import conformidad
    corpus = os.path.join(root, "out", "conforme")
    require(os.path.join(corpus, "objetivos.json"), "python3 conforme.py todos --semilla 525608750")
    cases, seed = conformidad.importar_pruebas(corpus)
    arena.LADO = arena._generar().lado_de(seed)
    with open(os.path.join(corpus, "objetivos.json"), encoding="utf-8") as handle:
        written = json.load(handle).get("objetivos", {})
    missing = [name for name, entry in cases.items() if entry[2] is not None and name not in written]
    if missing:
        raise SystemExit("el corpus de conformidad está incompleto, faltan objetivos de: %s\n  genéralo entero con "
                         "python3 conforme.py todos --semilla %s" % (", ".join(missing), seed))
    paths = {name: os.path.join(corpus, name + ".pdf") for name in cases}
    for path in paths.values():
        require(path, "python3 conforme.py todos --semilla %s" % seed)

    def run(name):
        group, _, target, _ = cases[name]
        result = conformidad.una("tartesopdf", name, target, paths[name], conformidad.LIMITE, seed)
        return {"tipo": "caso", "nombre": name, "grupo": group, "clase": result["clase"], "dif": result["dif"],
                "medio": result["medio"], "objetivo": result["objetivo"], "casillas": result.get("casillas"),
                "senal": result["senal"], "stderr": last_line(result["stderr"])}

    return seed, conformidad.LIMITE, list(cases), run


def fuzz_names():
    import hostil
    seeds = list(hostil.SEMILLAS_FUZZ)
    per_seed = max(1, FUZZ_CASES_AT_ARENA_3377830E // len(seeds))
    return ["fuzz_%s_%04d" % (seed, group * per_seed + index)
            for group, seed in enumerate(seeds) for index in range(per_seed)]


def stability_cases(arena, root):
    import estabilidad
    corpus = estabilidad.HOSTIL
    fuzz = os.path.join(corpus, "fuzz")
    command = "python3 hostil.py todos --semilla 525608750"
    require(os.path.join(corpus, "semilla.json"), command)
    require(fuzz, command)
    cases = {name: (entry[0], os.path.join(corpus, name + ".pdf")) for name, entry in estabilidad.importar_casos().items()}
    for name in fuzz_names():
        cases["fuzz/" + name] = ("fuzz", os.path.join(fuzz, name + ".pdf"))
    for _, path in cases.values():
        require(path, command)

    def run(name):
        group, path = cases[name]
        with tempfile.TemporaryDirectory() as directory:
            command_line = arena.comando("tartesopdf", path, os.path.join(directory, "caso"), [1])
            state, signal_name, _, _, _, stderr = estabilidad.ejecutar(command_line, estabilidad.LIMITE)
        return {"tipo": "caso", "nombre": name, "grupo": group, "clase": state, "senal": signal_name,
                "stderr": None if state == "aguanta" else last_line(stderr)}

    return estabilidad.semilla_corpus(), estabilidad.LIMITE, list(cases), run


SUITES = {"conformidad": conformance_cases, "estabilidad": stability_cases}


def main():
    inventory_only = sys.argv[5:] == [INVENTORY_FLAG]
    if len(sys.argv) != (6 if inventory_only else 5) or sys.argv[3] not in SUITES:
        raise SystemExit("uso: conformance.py RUTA_ARENA BINARIO conformidad|estabilidad PROCESOS [%s]" % INVENTORY_FLAG)
    root, binary = os.path.abspath(sys.argv[1]), os.path.abspath(sys.argv[2])
    sys.path[:0] = [os.path.join(root, "medir"), root]
    import arena
    arena.comando = lambda reader, file, prefix, pages: [binary, file, str(arena.LADO), prefix, *map(str, pages)]
    arena.maquina = lambda: None
    seed, limit, names, run = SUITES[sys.argv[3]](arena, root)
    if inventory_only:
        return
    emit({"tipo": "corpus", "semilla": seed, "lado": arena.LADO, "limite": limit, "casos": names})
    with ThreadPoolExecutor(int(sys.argv[4])) as executor:
        for record in executor.map(run, names):
            emit(record)


if __name__ == "__main__":
    main()
