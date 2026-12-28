# 0002. Inflado por filas en un hilo aparte

- Estado: Aceptado
- Fecha: 2026-12-27

## Contexto

Una imagen de gran formato puede ocupar varios GB sin comprimir, más de lo que cabe en un array. Para dibujarla hay que descomprimirla por trozos, y `renderPage` es síncrono y debe seguir siéndolo.

Medido con Bun 1.4.5 en un Apple M4, sobre datos con ruido:

| Opción | MB/s de salida | Observación |
|---|---:|---|
| `inflateSync` | 300 | Necesita la salida entera en memoria |
| `createInflate` en el hilo principal | — | Tras `write` no entrega nada hasta ceder el bucle de eventos |
| `_processChunk` y `_handle.writeSync` de `node:zlib` | — | API privada |
| `inflatePartial`, el inflador propio | 185 | Habría que hacerlo reanudable |
| `zlib` del sistema con `bun:ffi` | 560 | Depende de una biblioteca del equipo |
| `createInflate` en un hilo, con `Atomics.wait` | 630 | Solo API pública, también en el binario compilado |

## Decisión

Las imágenes que no caben enteras se inflan con `createInflate` en un hilo, que deja los trozos en un anillo de memoria compartida. El hilo principal espera con `Atomics.wait` y deshace el predictor fila a fila. El código del hilo viaja dentro del ejecutable como una URL de `Blob`, así que la compilación no cambia.

El inflador propio sigue siendo el que rescata los streams dañados que caben en memoria.

## Consecuencias

- Inflado y predictor trabajan a la vez en dos núcleos.
- La memoria del inflado es fija: el anillo y las ventanas de `zlib`.
- De un stream dañado en mitad solo se conserva lo que `zlib` llegó a entregar.
- El hilo se arranca por imagen y solo para las que no caben, así que los documentos normales no pagan nada.
- Si el hilo no se puede crear o falla, cuesta la imagen y no la página. Mientras el hilo principal está bloqueado no recibe eventos, así que el hilo avisa de sus fallos por la memoria compartida.
- Si el hilo pasa 2 s sin dar señales, no haya arrancado o se haya parado a medias, se le abandona y la imagen se descomprime en el hilo principal con el inflador propio, reanudable y de memoria fija, saltando los bytes ya entregados. Es más lento, así que solo es un relevo: un hilo lento que se dé por muerto cuesta tiempo de la página, no píxeles. En un stream dañado, el relevo puede recuperar más bytes que `zlib`, así que la imagen puede salir algo más completa que con el hilo. El plazo cubre varias veces el peor arranque en frío medido (540 ms en macOS, con carga 130).
