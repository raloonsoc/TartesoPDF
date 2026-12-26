# Convenciones del backlog

> Los formularios de las issues están en [`.github/ISSUE_TEMPLATE/`](../.github/ISSUE_TEMPLATE/) y las etiquetas, en [`.github/labels.yml`](../.github/labels.yml).
> Este documento recoge las reglas que un formulario no puede expresar, y el motivo de cada una.
> El flujo de trabajo para contribuir está en [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## Por qué existen estas reglas

El valor de este backlog no es la lista de tareas: es que **cada issue deja escrito por qué se decidió así**. Sin eso, quien la implemente (tú dentro de tres meses, o un agente en otra sesión) «mejorará» algo que estaba puesto por una razón, y la razón se perderá.

## Formularios de planificación: dos géneros

| | Épica | Tarea |
|---|---|---|
| Responde a | ¿Por qué existe este bloque y cuándo se cierra? | ¿Qué escribo y dónde? |
| `Hecho cuando` | Resultado de producto | Comando, test o experimento |
| Ficheros y firmas | No | Sí |
| `⚠️` | No | Solo si hay una trampa real |

Un formulario único dejaría media docena de campos vacíos en las épicas. **Un formulario con secciones en blanco por costumbre enseña a ignorarlo entero**, y la siguiente issue vuelve a ser un párrafo sin estructura.

El campo `Pista de enfoque` de una tarea es un punto de partida para el plan, no un contrato: el plan se vuelve a diseñar justo antes de implementar, así que es normal que cambien las rutas y las firmas escritas al crearla.

### Formularios de entrada: informe de error y propuesta de función

Los escribe cualquiera, así que recogen pruebas (pasos, plataforma, un PDF de ejemplo) en vez de motivos. Llegan con `S-needs-triage`. Una vez clasificados, quien mantiene el proyecto los enlaza como subissues de una épica o reescribe el trabajo como tareas.

### Issues de seguimiento: un nivel intermedio, no un tercer género

Cuando una épica pasa de unas diez tareas, se agrupan en **issues de seguimiento**: hijas de la épica y madres de las tareas. Usan el **formulario de seguimiento**, igual que el de épica porque responde a la misma pregunta a menor escala. Las tareas no cambian.

La agrupación es solo jerárquica: los enlaces `blocked by` siguen uniendo tareas entre sí, aunque estén en bloques distintos. Ejemplo: E4 → `E4.A`…`E4.D`.

## Las reglas

### 1. El porqué es obligatorio, también en las tareas mecánicas

Si parece que no hay motivo, casi siempre hay una restricción que lo explica. *«Limitar la profundidad del árbol de páginas»* parece una línea mecánica; su porqué es que un fichero hostil puede anidar un millón de nodos y agotar la pila antes de dibujar una sola página.

Si de verdad no aparece ningún motivo, sospecha de la issue antes que de la regla: quizá estés cortando el trabajo demasiado fino.

### 2. Si la trampa y el motivo son lo mismo, se dice una vez

Al decodificar streams, *«no te fíes de `/Length`, porque los ficheros reales mienten»* es a la vez el motivo del diseño y el aviso de implementación. Va en **Por qué**, y se omite `⚠️`. Si se repite en dos bloques, uno de los dos acabará desfasado.

### 3. `⚠️` solo cuando hay una trampa real

Añadir un tipo como `ObjectReference` no necesita `⚠️`: el tipo es la tarea. Implementar la regla de relleno nonzero sí tiene trampas de verdad (aristas que solo rozan una línea de barrido, subpaths sin cerrar o figuras que se cruzan consigo mismas).

Rellenar `⚠️` por costumbre produce avisos inventados, y **un aviso inventado diluye los reales**: justo lo contrario de lo que se busca.

### 4. `Hecho cuando` es una frase observable y **falsable**

Este último requisito es el más estricto y el más útil. Un buen criterio se escribe desde el fallo que evita, no desde el camino feliz:
*El test falla si un fichero con la tabla xref rota acaba en error en vez de reconstruirse recorriendo sus objetos.*

**Si un criterio no describe nada que pueda salir mal, no comprueba nada.**

En las tareas con lógica, `Hecho cuando` es el primer test en rojo del ciclo TDD (ver `AGENTS.md`). La issue y el ciclo describen la misma comprobación.

Orden de preferencia al escribirlo:

1. **Experimento real, de principio a fin:** *una factura escaneada del corpus público se dibuja con sus fuentes incrustadas y coincide con los jueces de referencia*. Prueba toda la cadena, que es donde suelen romperse los lectores.
2. **Comando ejecutable:** *`just release-preflight` pasa sin avisos*. No es ambiguo, pero se reserva para tareas de herramientas y del repositorio.
3. **Invariante del sistema:** *el test de arquitectura pasa, así que `raster` no importa ningún módulo de PDF*.

Prohibido: las listas de tareas (se van marcando mientras nada funciona) y nombrar ficheros o funciones (*«existe `src/fonts/cff.ts`»* no es un criterio, solo repite la tarea).

### 5. La jerarquía y las dependencias nunca se escriben en el texto

Se enlazan con las **subissues** y la relación **`blocked by`** nativas de GitHub. Nunca escribas `Parte de #N` ni `Depende de:` en el cuerpo.

No dupliques un estado que se deduce: si una relación vive en el texto *y* en el grafo de GitHub, el día que la issue cambie de madre el texto mentirá en silencio. El grafo es justo la parte del backlog que una máquina debe poder consultar: *«¿qué puedo empezar hoy?»* se responde con una consulta, no leyendo todas las issues.

Además, GitHub calcula solo el progreso de las épicas.

**El coste:** `gh issue view` no enseña estas relaciones. Se consultan así:

```bash
gh api repos/:owner/:repo/issues/N/dependencies/blocked_by -q '.[].number'
gh api repos/:owner/:repo/issues/N/sub_issues -q '.[].number'
```

### 6. Enlaza documentos de diseño solo cuando existan

Configurar las etiquetas o el CI no sale de un ADR ni de un documento de diseño. Enlazarlos de todos modos es ruido disfrazado de rigor. Si no hay sección que aplique, omite la referencia.

## Etiquetas

Se declaran en [`.github/labels.yml`](../.github/labels.yml) y las sincroniza el workflow `Sincronizar etiquetas`; las que se creen a mano en la web se borran en la siguiente sincronización. Cada prefijo responde a una pregunta:

| Prefijo | Pregunta | Valores | Cuántas |
|---|---|---|---|
| `A-` | ¿Qué parte del código? | `cos`, `filters`, `fonts`, `images`, `content`, `raster`, `render`, `cli`, `infra`, `docs` | Una o más |
| `C-` | ¿Qué tipo de issue? | `bug`, `feature`, `task`, `epic`, `tracking`, `performance` | Exactamente una |
| `P-` | ¿Cómo de urgente? | `critical`, `high`, `medium`, `low` | Como mucho una, al clasificar |
| `S-` | ¿A qué espera? | `needs-triage`, `needs-info`, `needs-design`, `waiting-on-upstream` | Como mucho una; se quita al resolverse |
| `O-` | ¿Solo en una plataforma? | `macos`, `linux` | Solo si la issue es de una plataforma |

`good first issue` y `help wanted` conservan el nombre exacto de GitHub, porque GitHub las muestra en la página para contribuir.

**No existe `S-blocked`**: los bloqueos viven en el grafo nativo (regla 5). Tampoco hay `duplicate`, `invalid` ni `wontfix`: para eso están los motivos de cierre de GitHub.

Las épicas y las issues de seguimiento llevan las etiquetas `A-` de su bloque.

## Hitos

**Hito = versión** (`v0.1.0`, `v0.2.0`), nunca una épica. La jerarquía vive solo en las subissues; el hito registra otro dato, *cuándo* sale algo. Una issue solo recibe hito cuando se compromete para esa versión.

## Títulos

- `EN · Nombre` para épicas (`E1 · Estructura del documento`)
- `EN.X · Nombre` (`X = A, B, C…`) para issues de seguimiento (`E3.A · Fuentes incrustadas`)
- `N.M · Descripción` para tareas (`1.2 · Reconstruir una tabla xref rota`)

El prefijo numérico mantiene ordenado el backlog sin depender de un tablero.
