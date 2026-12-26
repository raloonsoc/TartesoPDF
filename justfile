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
    bun build --compile --minify --outfile {{binary}} src/cli/main.ts

release-preflight: format-check lint test build
