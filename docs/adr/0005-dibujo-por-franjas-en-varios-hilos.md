# 0005. Dibujo por franjas en varios hilos

- Estado: Aceptado
- Fecha: 2026-12-28

## Contexto

Las páginas pesadas usan un solo núcleo aunque la máquina tenga varios. Cada medición de la arena es un proceso en frío: un hilo nuevo paga su arranque, vuelve a abrir el documento y empieza con el código sin optimizar. La mayoría de las páginas se dibuja en menos tiempo del que cuesta eso.

Dibujar una página tiene dos partes. La interpretación (content streams, fuentes, imágenes) es secuencial y no se reparte bien. El trabajo por píxel (cobertura, muestreo de imágenes, composición) solo depende de su fila en las superficies alineadas con la página.

## Decisión

- **Cada worker reabre el fichero e interpreta la página entera**, pero solo calcula los píxeles de sus franjas. Recibe el fichero en memoria compartida, el número de página y su presupuesto.
- **Franjas entrelazadas de 16 filas.** La fila `y` de la página es del worker `(y >> 4) % n`. Las capas de transparencia y las máscaras suaves recuerdan en qué fila de la página empiezan.
- **La geometría no cambia.** Una franja no altera tamaños, orígenes, recortes, ventanas de patrón ni límites: solo hace que los bucles de píxel se salten filas ajenas. Las filas propias se calculan con las mismas operaciones que con un solo núcleo, así que el dibujo es idéntico byte a byte. El módulo de rasterizado mantiene la lista de aristas activas en las filas que se salta, para que las propias sumen en el mismo orden.
- **Cada worker devuelve sus filas** copiándolas a un búfer compartido; el primero devuelve además los avisos de la página.
- **A los 150 ms, el hilo principal arranca los workers y espera** dentro de su propio dibujo, en una comprobación del reloj de `PageBudget`. Si los workers entregan la página, abandona la suya como si se hubiera agotado un presupuesto y descarta la caché de fuentes. Si no, sigue dibujando donde estaba, sin haber perdido nada.
- **La señal para repartir es el tiempo ya gastado.** No depende del nombre, el tamaño ni la forma del fichero.
- **Ante cualquier duda, el dibujo de un núcleo.** Los workers se descartan si alguno no arranca en 1 s, pasa 5 s sin dar señales de vida, falla, falla una operación de pintura o no completa la página por algo que no sea el plazo.
- **El worker es un segundo punto de entrada** de `bun build --compile`. En el binario se carga como `./render/page-worker.ts`, relativo a la raíz `src/`; sin compilar, desde el módulo vecino. Quien empaquete `render` de otra forma indica la ruta con `parallel.workerSpecifier`.
- `render` importa `node:worker_threads` y `node:os`. La tabla de dependencias entre módulos no cambia.

## Límites y plazos

- Como mucho 3 workers, y nunca más que los núcleos disponibles menos uno. Con menos de 2 no se reparte.
- Antes de arrancar se reserva la cuenta: 64 MiB por worker más su superficie, hasta 1,5 GiB de memoria residente del proceso. Si se supera esa cifra durante la espera, se terminan los workers.
- Los ficheros de más de 256 MiB no se reparten, ni las páginas que a la hora de arrancar ya han descomprimido más de 32 MiB: cada worker volvería a hacerlo.
- Si ya ha fallado una operación de pintura en el hilo principal, tampoco se reparte: los workers podrían no fallar y el dibujo cambiaría.
- Tampoco si quien abre el documento fija su propio reloj, presupuesto de trabajo o de bytes descomprimidos. Los workers cargan menos trabajo que un solo núcleo, porque no calculan las filas ajenas, así que con el presupuesto de trabajo por defecto una página que lo agotara con un núcleo podría salir completa.
- El plazo de la página es del conjunto: cada worker recibe lo que le queda al hilo principal menos 500 ms para entregar. Con menos de 1 s por delante no se reparte. Si el plazo se agota en los workers, la página se entrega a medias con lo que dibujaron todos.
- El presupuesto de trabajo y el de bytes descomprimidos son los de la página, por hilo.
- Al acabar la espera se terminan todos, también los que aún arrancan.
- Cada worker tiene sus cachés de fuentes, imágenes y patrones, y las pierde al terminar. No se conservan hilos entre páginas.

## Alternativas descartadas

Medidas en un Apple M4 (4 núcleos de rendimiento y 6 de eficiencia) con Bun 1.4.5 y el binario compilado, un proceso por medida, con carga de 6 a 22 por otro trabajo en el equipo: son orientativas. Los PDF son los de prueba de pdf.js.

| Alternativa | Medida | Motivo |
|---|---|---|
| El hilo principal sigue dibujando mientras los workers compiten con él | Mínimos con 3 workers: `perf_paths_curves` 1922 ms frente a 1131 esperando, `issue16263` 1785 frente a 908 | Ocupa un núcleo rápido y frena a los workers |
| 4 workers en lugar de 3 | Sin diferencia clara en las pesadas; en `issue13447`, que no gana, 660 ms frente a 617 | Cada worker de más repite la interpretación |
| Umbral según el trabajo cargado al presupuesto | A los 200 ms, las páginas que ganan llevaban de 11 a 123 millones de unidades y las que pierden de 57 a 89 | No separa unas de otras |
| Franjas contiguas, una por worker | Con 4 franjas, en `images` cada una costaba entre 0,42 y 2,32 s de CPU, y en `issue16263` entre 0,18 y 1,34 s | El más lento marca el tiempo total |
| El hilo principal interpreta y manda a los workers una lista de dibujo | No medida | `DrawTarget` recibe clausuras: máscaras suaves, mosaicos, fuentes de píxeles y filas de imagen. Habría que convertir todo en datos |
| Repartir cada relleno entre hilos que esperan | No medida | Exige sincronizar en cada operación y no reparte imágenes ni composición |

## Consecuencias

- Ganan las páginas cuyo coste está en los píxeles.
- **Una página de poco más de 150 ms cuyo coste está en interpretar tarda más**, porque los workers la interpretan de nuevo desde cero. En `issue13447` de pdf.js, de unos 280 ms, la medida fue de un 16 % a un 90 % peor según el umbral y la carga. El tiempo gastado no permite distinguirlas.
- Una página que con un núcleo queda a medias por tiempo puede salir completa.
- Mientras espera, el hilo principal no atiende eventos.
- Un proceso que solo dibuja páginas rápidas no crea ningún hilo.
- Todo bucle nuevo que escriba píxeles en una superficie alineada con la página puede saltarse las filas ajenas con `paintsRow`. Si no lo hace, el dibujo sigue siendo correcto y solo se pierde velocidad.
- Siguen haciéndose en todos los hilos la interpretación, la decodificación de imágenes, las máscaras de recorte, los mosaicos y las mallas.
- El binario crece unos 2 MB por el segundo punto de entrada.
