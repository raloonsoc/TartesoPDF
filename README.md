# TartesoPDF

![Logo de TartesoPDF: una cara tallada en piedra, con tocado y pendientes](docs/brand/readme-header.png)

[![CI](https://github.com/raloonsoc/TartesoPDF/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/raloonsoc/TartesoPDF/actions/workflows/ci.yml)
[![Última versión](https://img.shields.io/github/v/release/raloonsoc/TartesoPDF?label=versi%C3%B3n&color=4a1942)](https://github.com/raloonsoc/TartesoPDF/releases/latest)
[![Licencia: MIT o Apache 2.0](https://img.shields.io/badge/licencia-MIT%20o%20Apache%202.0-4a1942)](#licencia)
[![PDF arena](https://img.shields.io/badge/PDF%20arena-participante-4a1942)](https://pdf-arena.com/)

**Un motor de PDF escrito desde cero en TypeScript, sobre Bun, con los bucles críticos en Rust.** Lee un PDF y dibuja sus páginas como imágenes. Incluye un comando y un visor local que se abre en el navegador.

[Resultados](#resultados) · [Primeros pasos](#primeros-pasos) · [Visor](#visor) · [Qué admite](#qué-admite) · [Arquitectura](#arquitectura) · [PDF arena](#pdf-arena) · [Contribuir](#contribuir)

---

- **Motor propio.** Sin MuPDF, PDFium ni pdf.js, y sin paquetes de npm ni de Rust en ejecución. Bun pone el entorno y su Deflate.
- **Rápido desde la primera página.** El ejecutable se compila por adelantado, y los bucles que recorren píxeles, muestras o bits están en Rust.
- **Pensado para leer a diario.** Los documentos normales van primero, y el motor conserva el texto de cada página para buscarlo, seleccionarlo y copiarlo.
- **Preparado para ficheros hostiles.** El tiempo, el trabajo y la memoria tienen límite, y un objeto roto no se lleva por delante la página.

## Resultados

TartesoPDF compite en [PDF arena](https://pdf-arena.com/), una comparativa pública de lectores de PDF. Esta es la medición de la versión 0.2.0 que hizo la arena el 30 de diciembre de 2026, con la semilla 736113116:

| Prueba | Superadas |
|---|---:|
| Conformidad con el estándar | 230 de 239 |
| Estabilidad con ficheros hostiles | 271 de 277 |
| Páginas corrientes | 408 de 408 |
| Texto | 174 de 177 |
| PDFs reales | 788 de 800 |
| PDFs de internet, elegidos por sorteo | 1.290 de 1.292 |
| Monstruos (páginas extremas) | 15 de 16 |

Los datos salen del [registro de mediciones de la arena](https://github.com/devruso-php-caca/pdf-arena/blob/main/LECTORES.md), que también detalla los fallos. La arena añade pruebas a menudo: la clasificación al día está en [pdf-arena.com](https://pdf-arena.com/).

### Qué mejora desde la 0.1.0

La 0.2.0 lleva los bucles críticos en Rust y se compila por adelantado. Estas son mediciones propias, hechas el 29 de diciembre de 2026 en un Apple M4:

| Mediana | 0.1.0 | 0.2.0 |
|---|---:|---:|
| Primera página de un PDF, desde que arranca el comando | 108 ms | 31 ms |
| Memoria máxima de esa primera página | 98 MB | 47 MB |
| Pasar de página | 26 ms | 4,6 ms |
| Abrir y ver una página | 50 ms | 7,6 ms |
| Ampliar | 98 ms | 19 ms |

Las dos primeras filas son de 371 PDFs reales a 1.000 px; las otras tres, de las sesiones de lectura con PDFs de internet que define la arena.

## Primeros pasos

Necesitas [Bun](https://bun.sh/), en la versión de [`.bun-version`](.bun-version), y [`just`](https://github.com/casey/just). No hace falta instalar Rust: sus módulos van ya compilados en el repositorio. El CI prueba cada cambio en Linux y macOS.

```bash
git clone https://github.com/raloonsoc/TartesoPDF.git
cd TartesoPDF
just install
just build
```

Esto compila `dist/tartesopdf`, un ejecutable independiente que lleva dentro el entorno y las fuentes de sustitución.

### Dibujar páginas

```bash
dist/tartesopdf FICHERO.pdf LADO_PX PREFIJO PÁGINA [PÁGINA...]
```

Escribe cada página en `PREFIJO_pN.ppm`, con `LADO_PX` píxeles en su lado mayor, e imprime una línea JSON por paso. Por ejemplo, con la guía de marca del repositorio:

```console
$ dist/tartesopdf docs/brand/guia-de-marca.pdf 1000 guia 1
{"paso":"motor","nombre":"TartesoPDF","version":"0.2.0"}
{"paso":"abrir","s":0.0007,"paginas":8}
{"paso":"pagina","n":1,"s":0.0043,"pt":[1440,810],"px":[1000,563]}
```

`s` son los segundos de cada paso, aquí redondeados; `pt`, el tamaño de la página en puntos, y `px`, el de la imagen. El comando termina con código 0 si escribe todas las páginas, 1 si falla el documento o alguna página y 2 si los argumentos no son válidos. Una página que agota su presupuesto se escribe a medias y también cuenta como escrita: el aviso, `dibujada en parte`, sale por la salida de errores.

Los ficheros de más de 4 MB no se cargan enteros: se leen solo los trozos que hacen falta, salvo si hay que reparar un fichero roto ([ADR 0012](docs/adr/0012-lectura-del-fichero-por-trozos.md)).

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

## Qué admite

| Área | Funciones |
|---|---|
| Documento | Tablas y streams xref, object streams, cifrado estándar sin contraseña de apertura, PDFs que solo cifran sus adjuntos y reparación de ficheros rotos |
| Fuentes | TrueType, CFF, Type 1, Type 3 y compuestas, con sustitutas libres para las que no vienen incrustadas, también en chino, japonés y coreano |
| Imágenes | JPEG, JPEG 2000, JBIG2 y CCITT |
| Color y dibujo | ICC, Separation, DeviceN, degradados, mallas, patrones anidados, transparencia y máscaras suaves |
| Interactivo | Anotaciones, campos de formulario y capas |

No abre documentos que pidan contraseña ni los cifrados con clave pública, y los perfiles ICC de tabla, habituales en CMYK, se aproximan. La lista completa de límites está en [`docs/conformidad.md`](docs/conformidad.md#límites-conocidos).

## Arquitectura

```
cli ──► render ──► content ──► cos ──► filters
           │          ├──────► fonts
           │          └──────► images
           └──► raster
```

El visor vive en `viewer/`, fuera del motor, y lo usa directamente, sin pasar por el comando; el diseño está en el [ADR 0007](docs/adr/0007-visor-local-en-navegador.md).

Cada módulo tiene una sola responsabilidad, descrita en [`AGENTS.md`](AGENTS.md#arquitectura), y un test vigila qué puede importar cada uno. Las decisiones se registran en [`docs/adr/`](docs/adr/).

### Qué está en Rust

TypeScript lee el PDF, interpreta las páginas, pone los límites y decide cómo se dibuja cada cosa. Rust solo hace los bucles que se repiten por cada píxel, muestra o bit, y se ejecuta como WebAssembly, aislado del resto:

| Módulo de `rust/` | Qué hace |
|---|---|
| `pixels` | Rellena letras y formas simples, y pinta imágenes y capas |
| `coverage` | Calcula cuánto cubre cada píxel el resto de formas |
| `mesh` | Pinta los degradados de malla |
| `jpeg` y `jpx` | Hacen el trabajo pesado de decodificar JPEG y JPEG 2000 |
| `inks` | Convierte las tintas CMYK a color de pantalla |
| `calculator` | Ejecuta las funciones PostScript de los PDFs |

Si cambias alguno, necesitas Rust, en la versión de [`rust/rust-toolchain.toml`](rust/rust-toolchain.toml), y volver a generar el código que se guarda en `src/`:

```bash
bun scripts/generate-rust-modules.ts
```

El motivo del reparto y lo que se descartó están en el [ADR 0011](docs/adr/0011-bucles-criticos-en-rust-y-compilacion-anticipada.md).

## PDF arena

El motor trata igual los PDFs de la arena que cualquier otro:

- **No reconoce las pruebas.** Nada depende de la semilla, el nombre, el tamaño ni la forma en que la arena escribe sus ficheros. Cada ruta rápida comprueba sus condiciones en cualquier PDF y, si no se cumplen, sigue el camino general.
- **Corta por tiempo y lo dice.** Cada página tiene un plazo de 84 segundos. Las de un mismo proceso se reparten 86 y, cuando se acaban, a cada una de las que falten le queda 1. Al agotarse, escribe lo dibujado hasta entonces y avisa por la salida de errores. El plazo se eligió a partir de los 90 segundos por sesión de la arena ([ADR 0010](docs/adr/0010-un-solo-plazo-por-pagina.md)).
- **Declara lo que toma de otros.** No lleva código de otros lectores. Los recursos incluidos, la aritmética de fdlibm, las ideas de otros proyectos y los colores medidos en otros lectores para ajustar el CMYK están en [`docs/licencias-de-terceros.md`](docs/licencias-de-terceros.md).

Para repetir las mediciones en tu equipo, con un clon de la arena:

| Orden | Qué mide | Guía |
|---|---|---|
| `just arena RUTA` | Páginas corrientes y arranque en frío | [`docs/arena.md`](docs/arena.md) |
| `just conformidad RUTA --estabilidad` | Conformidad y estabilidad | [`docs/conformidad.md`](docs/conformidad.md) |
| `just frio` | Reparto del tiempo en frío; no necesita la arena | [`docs/frio.md`](docs/frio.md) |

## Contribuir

Lee [`CONTRIBUTING.md`](CONTRIBUTING.md) para conocer el flujo de trabajo y [`AGENTS.md`](AGENTS.md) para las reglas de ingeniería. `just release-preflight` ejecuta lo mismo que el CI. Los cambios de cada versión están en [`CHANGELOG.md`](CHANGELOG.md) y en las [publicaciones](https://github.com/raloonsoc/TartesoPDF/releases), y las vulnerabilidades se comunican en privado, como explica [`SECURITY.md`](.github/SECURITY.md).

## Autores

[raloonsoc](https://github.com/raloonsoc) y [angelmsz](https://github.com/angelmsz).

## Licencia

Puedes elegir entre [Apache 2.0](LICENSE-APACHE) y [MIT](LICENSE-MIT). Las fuentes, las tablas de caracteres y el entorno que van en el ejecutable tienen su propia licencia: están en [`docs/licencias-de-terceros.md`](docs/licencias-de-terceros.md).
