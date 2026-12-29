# 0012. Lectura del fichero por trozos

- Estado: Propuesto
- Fecha: 2026-12-29

## Contexto

Abrir un PDF cargaba el fichero entero en memoria. Con uno de 2 GB eran 2,5 GB residentes para dibujar una página, y con el disco frío la apertura tardaba 1,4 segundos, casi todos leyendo bytes que nadie iba a usar.

## Decisión

- **`cos` lee a través de `FileBytes`**, que tiene el fichero entero o lo pide por bloques de 4 KB a un lector `{ length, read }`. Cada bloque se lee una vez.
- **Quien abre el documento decide.** `render` acepta los bytes o un lector y no sabe nada del disco. `cli` entrega los ficheros de hasta 4 MB enteros, porque es más rápido, y los demás como lector.
- **Un objeto se analiza en una ventana** de 4 KB. Si el analizador llega cerca de su final, se repite con una ventana ocho veces mayor, para no confundir un corte de la ventana con el final del fichero.
- **La reparación y las búsquedas en todo el fichero lo cargan entero**, como antes.

## Alternativas descartadas

- **`Bun.mmap`:** es más sencillo e igual de rápido, pero si otro programa recorta el fichero mientras está abierto, el sistema mata el proceso y no hay error que capturar.
- **Bloques mayores:** con 64 KB, abrir el PDF de 2 GB leía 233 MB; con 4 KB lee 29.
- **Fiarse de `/Count` para no recorrer el árbol de páginas:** abriría antes, pero un fichero puede mentir sobre sus páginas.

## Consecuencias

- El PDF de 2 GB se abre en unos 90 ms con unos 230 MB residentes.
- **El fichero tiene que seguir en su sitio mientras se dibuja.** Si encoge o falla una lectura, se pierde lo que dependía de ese trozo, con un error que lo explica.
- La memoria de un lector reserva el tamaño del fichero, pero solo ocupa los bloques leídos.
