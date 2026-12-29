# 0007. Visor local en el navegador con un servidor de bucle local

- Estado: Aceptado
- Fecha: 2026-12-28

## Contexto

El motor ya sabe abrir un PDF, dibujar sus páginas y recuperar su texto, pero la arena solo mide el dibujo. Para leer un documento a diario hace falta una interfaz que permita abrirlo, moverse por él y trabajar con su texto sin que el motor dependa de la interfaz. La épica #5 pide decidir la forma del visor antes de llenarlo de funciones.

Las restricciones son las de `AGENTS.md`: sin dependencias en ejecución, sin otro lenguaje ni cadena de herramientas, y `render` debe poder usarse desde cualquier programa sin conocer el protocolo de la arena. El prototipo se escribe en TypeScript puro y usa Canvas para pintar la superficie que devuelve `render.openDocument`.

## Decisión

- **Un servidor Bun local que sirve una interfaz web y habla con `render`.** El proceso se escucha solo en `127.0.0.1` y el puerto lo elige el sistema. La interfaz se abre en el navegador del equipo; no se empaqueta una ventana nativa ni un motor dentro del navegador.
- **Abrir y dibujar pasan a trabajadores aparte, con cola y concurrencia limitadas.** `viewer/engine-pool.ts` mantiene como máximo dos workers de Bun, cada uno con su propio documento abierto en caché; el bucle principal solo atiende HTTP y puede responder a otras peticiones mientras se dibuja. Cada worker procesa un trabajo cada vez y su cola está acotada a 32 trabajos. Las peticiones canceladas antes de empezar se descartan sin llegar al motor. Es la condición con la que se acepta esta decisión.
- **El motor no sabe que existe el visor.** El visor importa `openDocument` de `src/render` y usa las mismas llamadas que el CLI o los tests (`renderPage`, `pageText`). La interfaz vive en `viewer/`, fuera de `src/`, para que el test de arquitectura siga vigilando el motor sin cambios.
- **El fichero se sube desde el navegador y nunca se pide una ruta al servidor.** La interfaz lee el `File` elegido y manda sus bytes a `POST /api/documents`. El servidor no tiene ningún parámetro que acepte una ruta del sistema: las únicas rutas que sirve son la interfaz y una lista cerrada de recursos de marca de `docs/brand/`.
- **Protección del bucle local.** Cada petición comprueba que `Host` sea exactamente `127.0.0.1:<puerto>` para impedir que un dominio exterior que resuelva a bucle local use el servidor (DNS rebinding). Las llamadas a `/api/` exigen además un token aleatorio de 32 bytes enviado en la cabecera `X-Tarteso-Token`; el token viaja en el fragmento `#token=…` de la dirección inicial, que el navegador no manda al servidor, y la interfaz lo borra de la barra al arrancar. Las escrituras exigen `Origin` igual al origen del visor y los `OPTIONS` de preflight se rechazan sin cabeceras CORS. El token se compara en tiempo constante.
- **Límites antes de reservar memoria.** Como mucho 64 MiB por subida, 8 documentos y 256 MiB en total; la plaza y los bytes se reservan antes de leer el cuerpo, se liberan al terminar y cuentan las subidas en curso, de modo que dos subidas simultáneas no superan el cupo. El cuerpo se lee por trozos y se corta en cuanto pasa del límite. Se rechazan documentos de más de 10.000 páginas y el lateral de dibujo se acota entre 32 y 3000 píxeles. El motor conserva sus presupuestos de apertura y página (10 s y 15 s en el visor).
- **Interfaz en español e identidad de marca.** La página usa `docs/brand/tokens.css`, el logo y el icono de `docs/brand` en un diseño de dos zonas: un panel lateral plegable, con la búsqueda, las miniaturas, el índice y el estado del dibujo, y la zona de lectura, con una sola barra de herramientas y un carril de capítulos. Las fuentes de la marca y los iconos se sirven desde el propio visor, sin peticiones al exterior. Los textos de error del servidor o del fichero se insertan con `textContent`, nunca como HTML. La respuesta lleva CSP sin scripts en línea (`script-src 'self'`), `X-Frame-Options: DENY`, `nosniff` y `Referrer-Policy: no-referrer`.
- **Protocolo mínimo.** `POST /api/documents` abre un PDF y devuelve `{ id, name, pageCount, size }`; `GET /api/documents/:id/pages/:n?side=N` devuelve los píxeles RGBA en bruto con cabeceras de tamaño de página (`x-page-width`, `x-page-height`, puntos y tiempo de dibujo); `GET` y `DELETE /api/documents/:id` consultan y cierran la sesión. Los módulos de rutas futuros se cargan desde `viewer/routes/` sin tocar el servidor base.
- **El cliente es TypeScript sin compilación previa.** El servidor transpila los módulos de `viewer/client/` con `Bun.Transpiler` y el navegador los ejecuta como módulos ES. No hay `node_modules` de interfaz ni paso de construcción adicional.

### Alternativas descartadas

| Alternativa | Motivo |
|---|---|
| Ventana nativa (Tauri, Electron u otro) | Añade un runtime o una cadena de herramientas externa y rompe la regla de no sumar dependencias ni lenguajes por una decisión de interfaz. |
| Visor en la terminal | Cómodo para textos planos, pero no permite seleccionar con el ratón ni enseñar la página tal como se dibuja. |
| Portar el motor a WebAssembly para usarlo entero en el navegador | Multiplica el trabajo y duplica el motor; además el motor usa APIs de Bun y de Node que habría que sustituir. El servidor local reutiliza el motor actual sin cambios. |
| Servir el fichero por ruta desde el servidor (`/?ruta=…`) | Cualquier página local podría intentar leer ficheros del equipo; subir los bytes desde el navegador elimina esa superficie. |
| Confiar solo en el bucle local | Otras páginas abiertas en el mismo navegador también llegan a `127.0.0.1`; sin Host, token y origen, un formulario o un script exterior podría pedir páginas o abrir documentos. |

## Medición en frío

El prototipo se midió con el script [`viewer/measure-cold.ts`](../../viewer/measure-cold.ts), que arranca un proceso nuevo de `bun viewer/main.ts` por pasada, espera a que el servidor esté listo, sube el documento por HTTP, pide la página 1 a 1000 px y cierra el proceso. El documento sale del corpus determinista de [`tests/cold/corpus.ts`](../../tests/cold/corpus.ts). Cada proceso arranca Bun desde el código TypeScript, no el binario compilado del CLI, así que incluye el arranque del servidor y la lectura de la interfaz.

Máquina: AMD Ryzen 7 8845HS w/ Radeon 780M Graphics, 15,3 GiB, Windows 11 Pro (10.0.26300). Bun 1.4.5. 11 pasadas por documento (`bun run viewer/measure-cold.ts --pasadas 11 --lado 1000`, con una pasada de calentamiento fuera de la tabla). Medianas en ms:

| Documento | Servidor listo | Abrir (subida + `openDocument`) | Página por HTTP (RGBA) | Dibujo del motor | Total desde el lanzamiento |
|---|---:|---:|---:|---:|---:|
| `texto` | 128,4 | 9,6 | 224,1 | 219,1 | 362,1 |
| `vectorial` | 126,6 | 9,7 | 176,9 | 173,2 | 316,2 |
| `escaneo` | 132,1 | 17,4 | 600,1 | 591,6 | 748,5 |

La mayor parte de la respuesta de una página es el dibujo del motor. El arranque del servidor y la interfaz ronda los 130 ms, muy por debajo de los primeros cientos de milisegundos que ocupa la página. Esta tabla se tomó con el prototipo inicial, que abría y dibujaba en el bucle principal; la decisión aceptada los pasa a workers, así que el arranque y la latencia de las peticiones cambiarán y habrá que repetir la medición con el equipo en calma y el visor empaquetado.

## Consecuencias

- El visor se abre con `bun viewer/main.ts` y se usa en el navegador del mismo equipo; no hay acceso remoto ni puerto configurable hacia fuera.
- La seguridad del prototipo se apoya en tres barreras independientes (Host, origen y token) y en límites explícitos. Si en el futuro se sirve otro origen o se incrusta en otra página, hará falta revisar esta decisión.
- Las rutas de la interfaz y el protocolo del servidor no forman parte de la API pública de `render`; se pueden cambiar sin tocar el motor.
- Cada worker mantiene su propia copia abierta del documento cuando hace falta; el servidor sigue guardando los bytes originales y los documentos se liberan al cerrarse la sesión. El coste es memoria duplicada acotada por el número de workers y el tope de documentos.
- El siguiente trabajo de la épica (#38, #39, #40 y #41) se construye como módulos del cliente y rutas del servidor, sin cambiar el protocolo de la arena ni añadir dependencias.
