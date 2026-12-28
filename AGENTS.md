# AGENTS.md

Guía de ingeniería para los agentes que trabajan en **TartesoPDF**, un motor de PDF escrito desde cero en TypeScript sobre Bun para competir en [PDF arena](https://pdf-arena.com/). `CLAUDE.md` y `GEMINI.md` apuntan aquí: esta es la única fuente de estas reglas.

---

## Arquitectura

Un solo paquete, sin dependencias en ejecución. **Una responsabilidad por módulo** dentro de `src/`:

| Módulo | Responsabilidad |
|---|---|
| `filters` | Decodifica streams: Flate, LZW, ASCII85, ASCIIHex, RunLength y predictores. Entran bytes, salen bytes. |
| `cos` | Objetos del PDF: analizador léxico y sintáctico, tablas y streams xref, object streams, cifrado, reparación de ficheros rotos y árbol de páginas. |
| `fonts` | Programas de fuente (TrueType, CFF, Type 1), codificaciones y CMaps. Convierte códigos de carácter en contornos y avances. |
| `images` | Códecs de imagen (JPEG y, más adelante, otros) y desempaquetado de muestras. |
| `content` | Intérprete de content streams: operadores, estado gráfico, recursos, espacios de color y funciones. |
| `wasm` | Ensamblador mínimo de WebAssembly: instrucciones, funciones y módulo binario. **No sabe nada de PDF ni de píxeles.** |
| `raster` | Píxeles: aplanado de paths, cobertura, trazos, recorte, fusión y composición. **No sabe nada de PDF.** |
| `render` | Dibuja una página: conecta `content` con `raster` y gestiona límites, cachés y workers. |
| `cli` | El comando `tartesopdf`: argumentos, protocolo de la arena y salida PPM. Lo más fino posible. |

Cada módulo se crea cuando llega su primera función; no se añaden módulos vacíos.

Los bucles por píxel, muestra o bit están en Rust, en `rust/`, y se guardan compilados dentro del módulo de `src/` que los usa (`*-code.ts`). Tras cambiarlos, ejecuta `bun scripts/generate-rust-modules.ts`. El resto del motor se escribe en TypeScript ([ADR 0011](docs/adr/0011-bucles-criticos-en-rust-y-compilacion-anticipada.md)).

### Reglas de dependencias (obligatorias)

- `cli -> render -> {cos, content, fonts, images, raster}`
- `content -> {cos, fonts, images, wasm}`
- `raster -> wasm`
- `cos -> filters`
- `filters`, `fonts`, `images` y `wasm` no importan ningún otro módulo.
- `src/` no importa ningún paquete de npm; solo lo que traen `bun:` y `node:`.

`tests/architecture.test.ts` hace cumplir estas reglas. Cambiar su tabla es una decisión de arquitectura y necesita un ADR.

---

## Decisiones

- Las decisiones de arquitectura se registran como ADR en `docs/adr/`. Respétalas; si un cambio contradice alguna, para y pregunta antes de escribir código.
- Usa el vocabulario de ISO 32000 en tipos, módulos y funciones (`xref`, `content stream`, `soft mask`).

### Uso real

El objetivo es un motor que sirva para leer PDFs a diario; la arena es la forma de medirlo.

- **Entre dos mejoras, primero la que se nota en documentos normales.** Los monstruos de la arena van después.
- **Conserva el texto.** `content` entrega cada glifo con su texto Unicode, cuando el PDF permite saberlo, y su posición en la página. No lo reduzcas a contornos antes de llegar a `render`: la búsqueda y la selección dependen de ello.
- **Conservar el texto no puede frenar el dibujo.** Lo que solo sirva para buscar o copiar se calcula cuando se pide.
- **`render` no depende de `cli`** ni del protocolo de la arena, para que un visor pueda usarlo directamente.

### Reglas de la arena

- **Nunca reconozcas un fichero de prueba.** Ningún código puede depender de la semilla, el nombre, el tamaño, una huella o la forma en que el generador de la arena escribe sus PDFs. Un atajo así deja fuera al lector.
- Las rutas rápidas solo valen si comprueban sus condiciones en cualquier PDF y, cuando no se cumplen, vuelven al camino general.
- Las ideas o el código que vengan de otro motor se acreditan en el pull request. En `parientes`, en la ficha de la arena, se declaran solo el motor, el código o las piezas de otro lector.

---

## Estilo de TypeScript

- **Idioma:** los identificadores y los nombres de fichero van en inglés. La documentación, los commits, las issues, los nombres de los tests y los mensajes para quien usa el programa van en español, con todas sus tildes.
- `camelCase` para funciones y variables, `PascalCase` para tipos, `SCREAMING_SNAKE_CASE` para constantes y `kebab-case.ts` para ficheros. Nada de `Manager`, `Helper` ni `Utils`.
- **Tamaño:** propón dividir un fichero cuando pase de unas 400 líneas o mezcle responsabilidades.
- **Superficie pública pequeña:** exporta solo lo que use otro fichero. Sin ficheros índice que reexporten.
- **Modela con tipos:** uniones discriminadas en vez de banderas o estados en texto; `undefined` en vez de valores centinela. Sin `any`, sin `!` y sin `as`, salvo justo después de la comprobación que lo demuestra.
- **Valida en la frontera:** nada de lo que se lee de un PDF es de fiar hasta que se convierte en un valor con tipo.
- **Primero funciones y datos simples.** Una clase solo si protege un invariante o es dueña de un recurso. Sin herencia, salvo de `Error`.
- **Sin valores mágicos:** los límites, tamaños y tolerancias son constantes con nombre.
- Cláusulas de guarda en vez de `if` anidados.

### Errores y ficheros hostiles

- Lanza subclases de `Error` con contexto. Nunca te tragues un error en silencio.
- Un objeto roto cuesta ese objeto, no la página; una página rota cuesta esa página, no el documento.
- **Pon límite a todo lo que controla el fichero:** profundidad de recursión, tamaño descomprimido, dimensiones de las imágenes, número de operadores y tiempo. Lleva la cuenta de los objetos visitados para cortar los ciclos.
- Comprueba el tamaño antes de reservar memoria. Nunca reserves fiándote solo de un número del fichero.

### Rendimiento

- Los bucles críticos trabajan sobre arrays tipados y objetos de forma estable: sin closures, spreads ni objetos nuevos por píxel, arista o glifo.
- Los datos grandes se procesan por filas: la arena tiene una imagen de 6 GB sin comprimir.
- **Cada medición es un proceso en frío.** Cuentan el arranque y el código sin optimizar: mide el binario compilado, nunca un bucle ya caliente.
- No afirmes que algo es más rápido sin medir antes y después.

---

## Calidad del código

```bash
just install             # Instala las herramientas de desarrollo fijadas
just format              # Formatea con Biome
just lint                # Lint de Biome y tsc
just test                # Todos los tests
just build               # Compila dist/tartesopdf
just release-preflight   # Todo lo que ejecuta el CI
```

- **Código que se explica solo, sin comentarios.** Sin código comentado o sin usar, `@ts-ignore` ni reglas de lint silenciadas.
- A la salida estándar solo se escribe con el protocolo de la arena. `console` está prohibido en `src/`.
- No reformatees ni arregles código ajeno a la tarea.

---

## TDD y tests

El ciclo es **Rojo → Verde → Refactor**: un test que falle por el motivo correcto, el código mínimo para que pase y, después, el refactor.

- **Errores:** sin un test que falle primero, no hay arreglo.
- **Analizadores y códecs:** entradas pequeñas construidas en el propio test, incluidas las truncadas y las que mienten.
- **Dibujo:** compara con una respuesta calculada a mano o conocida por construcción, nunca con lo que dibujábamos antes.
- Los tests viven en `tests/<módulo>.test.ts` y su nombre describe un comportamiento.
- No subas PDFs de terceros sin comprobar su licencia.

---

## Antes de dar por terminada una tarea

- [ ] `just release-preflight` pasa
- [ ] Cada cambio de comportamiento tiene su test
- [ ] No hay secretos, rutas personales, ficheros temporales ni código de depuración
- [ ] Todo lo que controla el fichero tiene un límite
- [ ] Se indica en qué plataformas se ha ejecutado el cambio

---

## Dependencias y entorno

- La versión de Bun está fijada en `.bun-version` y en `package.json`; tienen que coincidir.
- No añadas, quites ni actualices paquetes, ni cambies `tsconfig.json`, `biome.json` o el `justfile`, sin preguntar antes.

---

## Backlog e issues

El backlog vive en **GitHub Issues** y sigue [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) y [`CONTRIBUTING.md`](CONTRIBUTING.md):

1. **Primero, las dependencias:** comprueba que todas las issues de `blocked_by` están cerradas (`gh api repos/:owner/:repo/issues/N/dependencies/blocked_by -q '.[].number'`).
2. **Una rama o worktree por issue:** `issue-<N>-<slug-corto>`.
3. **Primero, el plan:** explora, diseña el enfoque y preséntalo para que se apruebe antes de escribir código de una issue.
4. **Cumple el «Hecho cuando»** de la issue mediante TDD.
5. **Git y pull requests:**
   - No hagas `commit`, `push`, ramas ni comandos destructivos de git si no te lo piden expresamente.
   - Formato de commit: `[#<N>] - <Descripción en infinitivo>`.
   - Los pull requests van contra `main`, incluyen `Closes #<N>` y necesitan el CI en verde.
