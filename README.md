# TartesoPDF

![Logo de TartesoPDF: una cara tallada en piedra, con tocado y pendientes](docs/brand/readme-header.png)

**Un motor de PDF escrito desde cero en TypeScript, sobre Bun.**

*Dibuja documentos reales con su texto, fotos, transparencias y degradados. Todavía no tiene visor: es un motor y un comando.*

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

Escribe cada página en `PREFIJO_pN.ppm`, con `LADO_PX` píxeles en su lado mayor, e imprime una línea JSON por paso. El ejecutable lleva dentro las fuentes de sustitución, así que no necesita nada más.

Cada página tiene un plazo de 38 segundos, y de hasta 84 si se le van en evaluar funciones PostScript; si se agota, se escribe lo dibujado hasta entonces. El motivo está en el [ADR 0008](docs/adr/0008-funciones-larguisimas.md).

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

## Autores

[raloonsoc](https://github.com/raloonsoc) y [angelmsz](https://github.com/angelmsz).

## Licencia

Puedes elegir entre [Apache 2.0](LICENSE-APACHE) y [MIT](LICENSE-MIT). Las fuentes, las tablas de caracteres y el entorno que van en el ejecutable tienen su propia licencia: están en [`docs/licencias-de-terceros.md`](docs/licencias-de-terceros.md).
