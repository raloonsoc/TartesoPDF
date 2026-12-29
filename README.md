# TartesoPDF

![Logo de TartesoPDF: una cara tallada en piedra, con tocado y pendientes](docs/brand/readme-header.png)

**Un motor de PDF escrito desde cero en TypeScript, sobre Bun.**

*Dibuja documentos reales con su texto, fotos, transparencias y degradados. Es un motor, un comando y un visor local que se abre en el navegador.*

[Objetivos](#objetivos) · [Primeros pasos](#primeros-pasos) · [Visor](#visor) · [Arquitectura](#arquitectura) · [Hoja de ruta](#hoja-de-ruta) · [Contribuir](#contribuir)

---

TartesoPDF lee un PDF y dibuja sus páginas como imágenes. Nace para competir en [PDF arena](https://pdf-arena.com/), una comparativa pública que puntúa a los lectores de PDF por corrección, velocidad, estabilidad y cobertura del estándar.

La nota de conformidad y lo que falta del estándar están en [`docs/conformidad.md`](docs/conformidad.md).

## Objetivos

- **Primero, dibujar bien los documentos normales.** En la arena, las páginas corrientes y los PDFs reales multiplican toda la nota.
- **Servir para el uso diario, no solo para la arena.** El motor conserva el texto de cada página, y el visor lo usa para buscar, seleccionar y copiar.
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

Cada página tiene un plazo de 84 segundos. Las de un mismo proceso se reparten 86 y, cuando se acaban, a cada una de las que falten le queda 1. Si el plazo se agota, se escribe lo dibujado hasta entonces. El motivo está en el [ADR 0010](docs/adr/0010-un-solo-plazo-por-pagina.md).

## Visor

El visor es todavía un prototipo. Se ejecuta con Bun desde el repositorio, sin compilar nada:

```bash
bun viewer/main.ts
```

El comando imprime una dirección `http://127.0.0.1:<puerto>/#token=…`. Ábrela completa en el navegador, porque el token es la clave de acceso, y arrastra un PDF a la ventana o pulsa **Elegir fichero**. `Ctrl+C` lo cierra. El documento no sale de tu equipo.

- **Lectura:** desplazamiento continuo, zoom y ajuste a la anchura o a la página completa. También con `Ctrl` o `Cmd` y `+`, `-`, `0` o la rueda del ratón; las flechas izquierda y derecha cambian de página.
- **Búsqueda** en todo el documento, con las coincidencias resaltadas. `Ctrl+F` o `Cmd+F` lleva al buscador, `Intro` va a la siguiente y `Mayús+Intro`, a la anterior.
- **Selección y copia** del texto en orden de lectura, también en páginas con columnas.
- **Miniaturas e índice** en un panel lateral plegable, y un carril con los capítulos y los resultados de la búsqueda.
- **Tono del papel** blanco, piedra o noche.
- **Pantalla completa** con la tecla `F`, que deja solo las páginas.
- **Enlaces** internos y web; los enlaces web piden confirmación antes de abrirse.

Admite documentos de hasta 64 MiB y 10.000 páginas. El resto de límites y su funcionamiento están en [`docs/visor.md`](docs/visor.md).

## Arquitectura

```
cli ──► render ──► content ──► cos ──► filters
           │          ├──────► fonts
           │          ├──────► images
           │          └──────► wasm
           └──► raster ──────► wasm
```

El visor vive en `viewer/`, fuera del motor, y lo usa directamente, sin pasar por el comando; el diseño está en el [ADR 0007](docs/adr/0007-visor-local-en-navegador.md).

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
