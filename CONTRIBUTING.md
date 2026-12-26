# Cómo contribuir a TartesoPDF

Esta guía explica el camino de una issue hasta un pull request fusionado. Las reglas de ingeniería están en [`AGENTS.md`](AGENTS.md) y las del backlog, en [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md).

Al participar aceptas el [Código de conducta](CODE_OF_CONDUCT.md).

## Informar de errores y proponer funciones

- Usa los formularios **Informe de error** o **Propuesta de función**, y busca antes entre las issues existentes, también las cerradas.
- Las vulnerabilidades se comunican en privado, como explica [`SECURITY.md`](.github/SECURITY.md), nunca en una issue pública.
- Para otras dudas, mira [`SUPPORT.md`](.github/SUPPORT.md).

Los informes nuevos empiezan con `S-needs-triage`. Quien mantiene el proyecto añade después las etiquetas de área (`A-*`) y prioridad (`P-*`), o pide más datos con `S-needs-info`.

## Ciclo de vida de una issue

```
S-needs-triage ──► clasificada (A-*, P-*) ──► subissue de una épica ──► asignada ──► cerrada por un PR
       │                   │
       ▼                   ▼
  S-needs-info       S-needs-design
```

- Las **épicas** y las **issues de seguimiento** agrupan trabajo con las subissues nativas de GitHub.
- Los **hitos** son versiones. Una issue solo recibe hito cuando se compromete para esa versión.
- Las **dependencias** usan la relación nativa `blocked by`. Antes de empezar, comprueba que todo lo que bloquea está cerrado.

## Preparar el entorno

1. Instala [Bun](https://bun.sh/) en la versión de `.bun-version`.
2. Instala [`just`](https://github.com/casey/just).
3. Ejecuta `just install` y `just release-preflight`.

## Hacer cambios

1. Comenta en la issue antes de empezar. Sin issue solo se aceptan erratas y arreglos triviales.
2. Crea una rama `issue-<N>-<slug-corto>`. Una issue por rama.
3. Sigue Rojo → Verde → Refactor. Con los errores, empieza por un test que falle.
4. No añadas ni actualices dependencias sin acordarlo antes en la issue.
5. Describe los cambios visibles en `## [Sin publicar]`, dentro de [`CHANGELOG.md`](CHANGELOG.md), con palabras sencillas.

## Commits y pull requests

- Commits: `[#<N>] - <Descripción en infinitivo>`; por ejemplo, `[#14] - Reconstruir tablas xref rotas`.
- Los pull requests van contra `main`, rellenan la plantilla y necesitan el CI en verde antes de la revisión.
- Acredita cualquier idea o código que venga de otro motor, con su licencia.

Las reglas son las mismas para personas y agentes.
