binary := "dist/tartesopdf"

install:
    bun install --frozen-lockfile

format:
    bunx biome format --write

format-check:
    bunx biome format

lint:
    bunx biome lint --error-on-warnings
    bunx tsc

test:
    bun test

build:
    bun build --compile --minify --bytecode --format=esm --outfile {{binary}} src/cli/main.ts src/render/page-worker.ts

comprobar-binario: build
    bun test ./tests/compiled/binary.check.ts

arena ruta: build
    bun tests/arena/measure.ts {{ruta}}

conformidad ruta *opciones: build
    bun tests/arena/conformance.ts {{ruta}} {{opciones}}

frio *opciones: build
    bun tests/cold/measure.ts {{opciones}}

release-preflight: format-check lint test build comprobar-binario
