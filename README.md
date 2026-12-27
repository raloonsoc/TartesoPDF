# TartesoPDF

![Logo de TartesoPDF: una cara tallada en piedra, con tocado y pendientes](docs/brand/readme-header.png)

**Un motor de PDF escrito desde cero en TypeScript, sobre Bun.**

*En sus comienzos: ya abre PDFs bien formados y sin cifrar y cuenta sus páginas, pero todavía no las dibuja.*

[Objetivos](#objetivos) · [Primeros pasos](#primeros-pasos) · [Arquitectura](#arquitectura) · [Hoja de ruta](#hoja-de-ruta) · [Contribuir](#contribuir)

---

TartesoPDF lee un PDF y dibuja sus páginas como imágenes. Nace para competir en [PDF arena](https://pdf-arena.com/), una comparativa pública que puntúa a los lectores de PDF por corrección, velocidad, estabilidad y cobertura del estándar.

La nota de conformidad y lo que falta del estándar están en [`docs/conformidad.md`](docs/conformidad.md).

## Objetivos

- **Primero, dibujar bien los documentos normales.** En la arena, las páginas corrientes y los PDFs reales multiplican toda la nota.
- **Servir para el uso diario, no solo para la arena.** El motor se diseña para que un visor pueda mostrar, buscar y copiar el contenido de cualquier PDF.
- **Aguantar los ficheros hostiles** con un error limpio: sin caídas, cuelgues ni memoria disparada.
- **Motor propio.** Sin MuPDF, PDFium ni pdf.js, y sin paquetes en ejecución. Bun pone el entorno y su Deflate.

## Primeros pasos

Necesitas [Bun](https://bun.sh/), en la versión de [`.bun-version`](.bun-version), y [`just`](https://github.com/casey/just).

```bash
git clone https://github.com/raloonsoc/TartesoPDF.git
cd TartesoPDF
just install
just build
```

Esto compila un ejecutable independiente, `dist/tartesopdf`, que sigue el protocolo de la arena:

```bash
dist/tartesopdf FICHERO.pdf LADO_PX PREFIJO PÁGINA [PÁGINA...]
```

Su cometido es escribir cada página en `PREFIJO_pN.ppm` e imprimir una línea JSON por paso. De momento abre PDFs bien formados y sin cifrar y cuenta sus páginas, pero todavía no las dibuja.

## Arquitectura

```
cli ──► render ──► content ──► cos ──► filters
           │          ├──────► fonts
           │          ├──────► images
           │          └──────► wasm
           └──► raster ──────► wasm
```

Cada módulo tiene una sola responsabilidad, descrita en [`AGENTS.md`](AGENTS.md#arquitectura), y un test vigila qué puede importar cada uno. Las decisiones se registran en [`docs/adr/`](docs/adr/).

## Hoja de ruta

1. **Primeras páginas:** objetos y xref, Flate, paths, trazos, color y texto TrueType.
2. **Documentos reales:** fuentes CFF y Type 1, JPEG, recortes, transparencia, degradados y reparación de ficheros rotos.
3. **Estabilidad y conformidad:** límites en todo y el resto de funciones del estándar.
4. **Velocidad:** WebAssembly, workers y funciones PostScript compiladas.
5. **Visor:** interfaz con desplazamiento, zoom, búsqueda, selección de texto y enlaces.

## Contribuir

Lee [`CONTRIBUTING.md`](CONTRIBUTING.md) para conocer el flujo de trabajo y [`AGENTS.md`](AGENTS.md) para las reglas de ingeniería.

## Licencia

Puedes elegir entre [Apache 2.0](LICENSE-APACHE) y [MIT](LICENSE-MIT).
