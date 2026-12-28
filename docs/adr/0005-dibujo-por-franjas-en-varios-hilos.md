# 0005. Dibujo por franjas en varios hilos

- Estado: Aceptado
- Fecha: 2026-12-28

## Contexto

Las páginas muy largas usan un solo núcleo aunque la máquina tenga varios, y algunas no caben en su plazo. Cada medición de la arena es un proceso en frío: un hilo nuevo paga su arranque, vuelve a abrir el documento y empieza con el código sin optimizar. La mayoría de las páginas se dibuja en menos tiempo del que cuesta eso: de 1133 PDF reales de pdf.js, solo 2 pasan de 1,5 s.

Dibujar una página tiene dos partes. La interpretación (content streams, fuentes, imágenes) es secuencial y no se reparte bien. El trabajo por píxel (cobertura, muestreo de imágenes, composición) solo depende de su fila en las superficies alineadas con la página.

## Decisión

- **Cada worker reabre el fichero e interpreta la página entera**, pero solo calcula los píxeles de sus franjas. Recibe el fichero en memoria compartida, el número de página y su presupuesto.
- **Franjas entrelazadas de 16 filas.** La fila `y` de la página es del worker `(y >> 4) % n`. Las capas de transparencia y las máscaras suaves recuerdan en qué fila de la página empiezan.
- **La geometría no cambia.** Una franja no altera tamaños, orígenes, recortes, ventanas de patrón ni límites: solo hace que los bucles de píxel se salten filas ajenas. Las filas propias se calculan con las mismas operaciones que con un solo núcleo, así que el dibujo es idéntico byte a byte. El módulo de rasterizado mantiene la lista de aristas activas en las filas que se salta, para que las propias sumen en el mismo orden.
- **Cada worker devuelve sus filas** copiándolas a un búfer compartido; el primero devuelve además los avisos de la página.
- **A los 3 s, el hilo principal arranca los workers y espera** dentro de su propio dibujo, en una comprobación del reloj de `PageBudget`. Si los workers entregan la página, abandona la suya como si se hubiera agotado un presupuesto y descarta la caché de fuentes. Si no, sigue dibujando donde estaba, sin haber perdido nada.
- **La señal para repartir es el tiempo ya gastado.** No depende del nombre, el tamaño ni la forma del fichero.
- **Ante cualquier duda, el dibujo de un núcleo.** Los workers se descartan si alguno no arranca en 1 s, pasa 5 s sin dar señales de vida, falla, falla una operación de pintura, no completa la página por algo que no sea el plazo o entregan fuera de él.
- **Cada worker tiene su estado y su latido** en la memoria compartida: un solo valor atómico dice si está pendiente, dibujando, ha dibujado o ha fallado. Así un worker vivo no tapa a otro que ha enmudecido, y un fallo no puede colarse entre dos lecturas.
- **El worker es un segundo punto de entrada** de `bun build --compile`. En el binario se carga como `./render/page-worker.ts`, relativo a la raíz `src/`; sin compilar, desde el módulo vecino. Quien empaquete `render` de otra forma indica la ruta con `parallel.workerSpecifier`.
- `render` importa `node:worker_threads` y `node:os`. La tabla de dependencias entre módulos no cambia.

## Límites y plazos

- El reparto es solo para páginas muy largas. **Una página normal no gana nada con él**, y con un umbral de 3 s no crea ningún hilo.
- Como mucho 8 workers, y nunca más que los núcleos disponibles menos uno. Con menos de 2 no se reparte.
- Antes de arrancar se hace la cuenta de memoria: 256 MiB por worker más su superficie, sobre la memoria residente que ya ocupa el proceso. El tope es la cuarta parte de la memoria del equipo (`os.totalmem`), hasta 4 GiB. Si no caben todos, arrancan menos. Si se supera el tope durante la espera, se terminan.
- Los ficheros de más de 256 MiB no se reparten, ni las páginas que a la hora de arrancar ya han descomprimido más de 32 MiB, contando las imágenes decodificadas enteras, las que se leen por filas y las mallas que se leen a trozos: cada worker volvería a hacerlo.
- Se piden como mucho 8 workers, y un número que no sea entero no reparte.
- Los presupuestos que duran lo que el documento no se reinician en los workers: cada uno recibe lo que le quedaba al hilo principal para conservar y descifrar al empezar la página, y cuántas fuentes tenía ya en la caché. El worker abre de cero, así que cobra todo lo que cobra el principal y además lo que este ya tenía cargado. Si se le deniega algo, o si sus fuentes sumadas a las del principal pasan del tope de 1024, falla y la página la termina el principal. Un documento que esté cerca de esos topes pierde el reparto.
- Lo que gastan los workers no se descuenta del documento, porque se libera con ellos. Tras una página repartida, la siguiente dispone de más presupuesto que con un solo núcleo. Si el documento roza esos topes, puede conservar fuentes que en serie se habrían sustituido: sale igual que si se hubiera dibujado sin pasar antes por la página repartida. El resultado ya dependía del orden de las páginas.
- Lo que el documento conserva de un stream, como un programa de fuente, se descuenta una sola vez. Por eso la caché de fuentes que se descarta tras repartir puede volver a cargarse sin agotar `maxRetainedBytes`.
- Si ya ha fallado una operación de pintura en el hilo principal, tampoco se reparte: los workers podrían no fallar y el dibujo cambiaría.
- Tampoco si quien abre el documento fija su propio reloj, presupuesto de trabajo o de bytes descomprimidos. Los workers cargan menos trabajo que un solo núcleo, porque no calculan las filas ajenas, así que con el presupuesto de trabajo por defecto una página que lo agotara con un núcleo podría salir completa.
- El plazo de la página es del conjunto. Antes de copiar el fichero y crear los hilos se fija un vencimiento común, medido con `performance.timeOrigin + performance.now()`, que comparten todos los hilos. Cada worker descuenta de él su arranque y su apertura, y deja 500 ms para entregar; el hilo principal no acepta una entrega posterior. Con menos de 1 s por delante no se reparte. Si el plazo se agota en los workers, la página se entrega a medias con lo que dibujaron todos.
- El presupuesto de trabajo y el de bytes descomprimidos son los de la página, por hilo.
- Cada worker tiene sus cachés de fuentes, imágenes y patrones, y las pierde al terminar. No se conservan hilos entre páginas.

## Medidas

`oraculo` de la arena, con el binario compilado, un proceso por medida, en un Apple M4 (4 núcleos de rendimiento y 6 de eficiencia) con carga de 9 a 15 por otro trabajo en el equipo. Mínimo de 3 repeticiones, alternando el orden.

| Workers como máximo | Tiempo | Memoria residente máxima |
|---|---|---|
| 4 | 13,7 s | 1,3 GiB |
| 6 | 19,7 s | 1,6 GiB |
| 8 | 21,3 s | 2,1 GiB |

Se elige 8 aunque en este equipo 4 sea más rápido. Las franjas son fijas, así que el worker que cae en un núcleo de eficiencia marca el total, y aquí solo hay 4 de rendimiento. La arena mide en un Apple M1 Pro con 8 núcleos de rendimiento, y en las medidas hechas sobre ese equipo, con 8 hilos y un plazo de 85 s, `firmamento` salió correcta en 66,9 s y `enigma` en 66,5 s, frente a unos 430 y 590 s de CPU con un solo hilo. Con 3 hilos, `oraculo` pasó de 21,9 a 11,4 s.

## Parada de los workers

La arena exige que ningún hilo siga trabajando cuando la página se devuelve. `worker.terminate()` no basta: no se puede esperar sin volver al bucle de eventos y, en Bun 1.4.5 con el hilo principal ocupado, detiene un bucle de JavaScript pero no uno de WebAssembly ni una secuencia de llamadas nativas.

Por eso la parada es cooperativa. En todos los caminos (éxito, fallo de un worker o de su arranque, silencio, plazo agotado y memoria) el hilo principal marca el aborto en la memoria compartida, espera hasta 200 ms a que cada worker que haya empezado anote su salida y solo entonces los termina. Un worker comprueba el aborto antes de abrir el documento, mientras lo abre y en cada comprobación del reloj de su `PageBudget`.

Se garantiza que, al volver `renderPage`:

- cada worker que empezó a dibujar ha salido del dibujo, si contestó en esos 200 ms;
- un worker que aún no había empezado no dibujará nada;
- a los que no contestaron se les ha pedido terminar, y uno que esté en un bucle de JavaScript deja de gastar CPU.

No se garantiza:

- que el sistema operativo haya retirado ya los hilos: la salida anotada es la del dibujo, y el cierre del hilo sigue por su cuenta;
- que un worker que no contesta porque está dentro de una operación larga sin comprobar el reloj (una llamada a zlib, un núcleo de WebAssembly que no cargue trabajo) pare antes de acabarla;
- nada sobre un worker que todavía esté cargando su módulo, más allá de que no dibujará;
- el hilo de descompresión de imágenes, que es anterior a este reparto y se cierra pidiéndoselo sin esperar. Si un worker abandona a media imagen, el suyo queda dormido hasta que termina el worker.

## Alternativas descartadas

Medidas con un umbral de 150 ms y 3 workers en un Apple M4 (4 núcleos de rendimiento y 6 de eficiencia) con Bun 1.4.5 y el binario compilado, un proceso por medida, con carga de 6 a 22 por otro trabajo en el equipo: son orientativas. Los PDF son los de prueba de pdf.js.

| Alternativa | Medida | Motivo |
|---|---|---|
| El hilo principal sigue dibujando mientras los workers compiten con él | Mínimos con 3 workers: `perf_paths_curves` 1922 ms frente a 1131 esperando, `issue16263` 1785 frente a 908 | Ocupa un núcleo rápido y frena a los workers |
| Umbral de 150 ms | En `issue13447` de pdf.js, de unos 280 ms y con el coste en interpretar, entre un 16 % y un 90 % peor según la carga | Las páginas normales no ganan y algunas pierden |
| Umbral según el trabajo cargado al presupuesto | A los 200 ms, las páginas que ganan llevaban de 11 a 123 millones de unidades y las que pierden de 57 a 89 | No separa unas de otras |
| Franjas contiguas, una por worker | Con 4 franjas, en `images` cada una costaba entre 0,42 y 2,32 s de CPU, y en `issue16263` entre 0,18 y 1,34 s | El más lento marca el tiempo total |
| El hilo principal interpreta y manda a los workers una lista de dibujo | No medida | `DrawTarget` recibe clausuras: máscaras suaves, mosaicos, fuentes de píxeles y filas de imagen. Habría que convertir todo en datos |
| Repartir cada relleno entre hilos que esperan | No medida | Exige sincronizar en cada operación y no reparte imágenes ni composición |

## Consecuencias

- Ganan las páginas muy largas cuyo coste está en los píxeles.
- Una página de poco más de 3 s cuyo coste está en interpretar puede tardar más, porque los workers la interpretan de nuevo desde cero. El tiempo gastado no permite distinguirla.
- Una página que con un núcleo queda a medias por tiempo puede salir completa.
- Mientras espera, el hilo principal no atiende eventos.
- Un proceso que solo dibuja páginas de menos de 3 s no crea ningún hilo de dibujo.
- Todo bucle nuevo que escriba píxeles en una superficie alineada con la página puede saltarse las filas ajenas con `paintsRow`. Si no lo hace, el dibujo sigue siendo correcto y solo se pierde velocidad.
- Siguen haciéndose en todos los hilos la interpretación, la decodificación de imágenes, las máscaras de recorte, los mosaicos y las mallas. De las mallas que se leen a trozos, cada worker lee todos los triángulos pero solo calcula los píxeles de sus franjas.
- El binario crece unos 2 MB por el segundo punto de entrada.
