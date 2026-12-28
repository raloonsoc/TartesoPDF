# 0006. Contenidos enormes leídos por partes

- Estado: Aceptado
- Fecha: 2026-12-28

## Contexto

Un plano de CAD puede traer más de 1 GB de contenido y cien millones de operadores en una sola página. El intérprete leía los content streams enteros y descartaba lo que pasaba de 64 MiB. Subir ese tope multiplica la memoria.

## Decisión

Los contenidos de hasta 64 MiB siguen como antes: se descomprimen enteros. Cuando los streams de `/Contents`, o un Form XObject, pasan de ahí, `content` los pide a `cos` como una fuente de bytes (`read(destino)` y `close()`) y los interpreta con una ventana de 1 MiB que avanza.

- La ventana solo se consume hasta el último operador completo. Si un operador, una cadena, una imagen en línea o un comentario llega al final de la ventana sin terminar, se descarta lo leído de él, se rellena la ventana y se vuelve a analizar. La ventana se duplica si no basta, hasta 64 MiB.
- Entre dos streams de `/Contents` se inserta un espacio. ISO 32000-1 (7.8.2) solo permite partir el contenido entre tokens, así que no se unen los tokens que un fichero haya cortado por la mitad.
- `cos` entrega por partes el último filtro Flate sin predictor. Los filtros anteriores (ASCII85, por ejemplo) se descomprimen enteros, con el tope de 256 MiB, así que su memoria la limita el fichero y no lo que se infla. Más de 32 KiB comprimidos se inflan en el hilo del ADR 0002, con su mismo relevo; menos, en el hilo principal con el inflador reanudable.
- Lo leído por partes no gasta el presupuesto de bytes descomprimidos de la página, que limita memoria: lo limitan el trabajo, el plazo y un tope propio de 4 GiB por página, común a `/Contents` y a los Form XObjects, unas cuatro veces el mayor contenido medido.
- En esta vía, `m`, `l`, `c`, `h`, `re`, `S` y `f` con sus operandos exactos se analizan sin crear tokens ni operandos. Cualquier otra cosa vuelve al analizador general.

## Consecuencias

- La memoria no crece con el tamaño inflado del contenido. Con una cadena de filtros, crece con lo que ocupa en el fichero.
- Un Form XObject enorme que se usa varias veces se descomprime cada vez.
- Un content stream dañado y leído por partes solo se anota si `zlib` detecta el daño.
- Los topes de operadores (268 millones) y glifos (33 millones, un millón por cadena) ya no protegen memoria, sino tiempo: son del orden de lo que cabe en el plazo de 25 s. La extracción de texto, que sí guarda cada glifo, sigue en un millón.
- El tope de segmentos por trazado sube a 8 millones y sus coordenadas a 32 millones (256 MiB). El aplanado añade como mucho 8 millones de segmentos de curva; a partir de ahí usa cuerdas, y cobra su trabajo para que el plazo se mire mientras aplana.
- Un trazo de más de 2 millones de puntos se aplana y se parte en guiones entero, pero su contorno se rasteriza por tandas que suman cobertura en una máscara, y se compone una sola vez: se conservan la fase, las uniones y los cierres sin que el contorno ocupe gigabytes.

## Formas diminutas

Los mismos contenidos llegan con decenas de millones de figuras, trazos y glifos menores que un píxel. `raster` los pinta sin construir contornos ni aristas:

- un polígono convexo o un trazo recto que quepa en un píxel de ancho y alto, por el área que cubre en cada píxel, con los mismos píxeles que el camino general;
- un glifo o un relleno curvo de ese tamaño, por el área que cubren sus subtrazados con `nonzero`, repartida entre los píxeles que toca, que es una aproximación; si se cruzan o su anidamiento es ambiguo, va al camino general;
- un trazo de más de 100.000 verbos y menos de 1/16 px de ancho, sumando su cobertura en un búfer y componiendo una vez.

Las dos primeras solo actúan a partir de los 100.000 pintados de una página: un documento corriente se dibuja exactamente como antes.

## Reparto entre núcleos

Con el ADR 0005, cada worker lee el contenido por partes desde el principio con su propia ventana, su inflador, su cuenta de bytes leídos y su cuenta de pintados, así que los umbrales saltan en el mismo pintado en todos. Las formas diminutas y la máscara de los trazos enormes escriben solo en las franjas propias.
